import {
  query as sdkQuery,
  type McpServerConfig,
  type Options,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
  type SpawnedProcess,
  type Settings,
  type SpawnOptions,
} from '@anthropic-ai/claude-agent-sdk';
import Anthropic from '@anthropic-ai/sdk';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import type { Writable } from 'node:stream';
import {
  AsyncQueue,
  claudeAccountSecrets,
  SECRET_NAMES,
  type AgentAccount,
  type AgentCapabilities,
  type AgentEvent,
  type AgentProvider,
  type AgentSession,
  type ContextUsage,
  type ModelInfo,
  type Effort,
  type SecretSource,
  type SessionOptions,
  type UsagePlan,
  type UsageTotals,
} from '@strukt/providers';
import {
  claudeAccountAgent,
  claudeAccountLabel,
  CLAUDE_AGENT,
  isAgentErrorCode,
  isStruktError,
  StruktError,
} from '@strukt/shared';
import { permitOptions } from './permit';
import { withShellHints } from './shellHints';
import { chargeIncrease, mapSdkMessage } from './map';
import { MCP_CONFIG_ARGS, MCP_CONFIG_FD, mcpConfigText, sdkMcpServers } from './mcp';
import { hostToolServer } from './host-tools';
import { skillsPlugin } from './skills';
import { backendModelId, CLAUDE_MODELS, claudeModel, usableModels, type ModelBackend } from './models';
import { checkClaudeCli, type RunCli } from './cli';
import { bundledClaude, bundledClaudeCodeVersion } from './version';
import { probeAccount, probeOptions } from './account';
import { LineTail, startupFailure } from './startup';
import { killGroup, LIFELINE_FD, REAP_GRACE_S, reaperArgv } from './reap';
import {
  CREDENTIAL_ENV,
  pinnedSettings,
  projectEnvConflicts,
  projectEnvRefusal,
  ROUTE_ENV,
  SCRUB_ENV,
} from './pin';
import { restoreClaudeConfig, snapshotClaudeConfig, type ClaudeConfigSnapshot } from './claudeConfigGuard';

/**
 * How Claude is reached: an Anthropic API key, your cloud account on Bedrock or Vertex, or the
 * Claude CLI you are signed in to (`claude_cli`): Strukt runs your own `claude` with no key, so it
 * uses that login and your plan's limits.
 */
export type ClaudeAuth =
  | { kind: 'api_key' }
  | { kind: 'claude_cli'; executable: string }
  | { kind: 'bedrock'; region: string; profile?: string; modelPrefix?: string }
  | { kind: 'vertex'; projectId: string; region: string };

/** Another Claude account, as a provider instance runs it (D22.3). */
export interface ClaudeAccountInstance {
  id: string;
  name: string;
  /** Its Claude Code folder in Strukt's data folder, made before sessions start. */
  configDir: string;
}

/** The Keychain entries a provider instance reads: the main account's, or the account's own. */
export function secretNamesOf(options: Pick<ClaudeProviderOptions, 'account'>): {
  apiKey: string;
  token: string;
} {
  return options.account
    ? claudeAccountSecrets(options.account.id)
    : { apiKey: SECRET_NAMES.anthropicApiKey, token: SECRET_NAMES.claudeOauthToken };
}

/** Why another account's session didn't start with a plan and no token of its own. */
export const accountNeedsToken = (name: string) =>
  `The Claude account ${name} signs in with Connect Claude. Connect it in Settings, under Connections › Claude accounts, then send your message again.`;

/** The auth to use now: fixed, or read each time a session starts (a setting can change it). */
export type ClaudeAuthSource = ClaudeAuth | (() => ClaudeAuth);
export const authNow = (auth: ClaudeAuthSource | undefined): ClaudeAuth =>
  typeof auth === 'function' ? auth() : (auth ?? { kind: 'api_key' });

export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => Query;

export interface ClaudeProviderOptions {
  /** Where the API key comes from (the Keychain in the app). Read when a session starts. */
  secrets: SecretSource;
  auth?: ClaudeAuthSource;
  /** The Agent SDK's `query`; tests pass a fake. */
  query?: QueryFn;
  /**
   * Another Claude account (D22.3): a provider instance of its own (`claude:<id>`, "Claude
   * (Work)") with its own Claude Code folder (`CLAUDE_CONFIG_DIR`) and its own Keychain entries.
   * Left out, the main account: your CLI's own folder and the main entries.
   */
  account?: ClaudeAccountInstance;
  /** Environment the agent process starts from. Default: the daemon's. */
  baseEnv?: Readonly<Record<string, string | undefined>>;
  /** Claude Code binary to run, if not the SDK's bundled one. */
  executable?: string;
  /** Strukt's own copy of Claude Code (the SDK's bundled binary), or null. Default: found on disk. */
  bundled?: () => string | null;
  /** The Claude Code version the SDK speaks; your CLI must be at least this. Default: the SDK's. */
  claudeCodeVersion?: string | null;
  /** Runs your CLI for its version (tests pass a fake). */
  runCli?: RunCli;
  /** Called with the agent process's stderr; never contains the key. */
  onStderr?: (line: string) => void;
  /**
   * Called with every message a session reads from the SDK, before it is mapped: the release
   * checks record them as replay fixtures (D22.2, `replay.ts`). It may hold secrets and paths,
   * so the recorder redacts before anything is kept.
   */
  onSdkMessage?: (message: SDKMessage) => void;
  /** How long Stop waits for Claude Code to confirm before it ends the session. Default 10 s. */
  interruptTimeoutMs?: number;
  /**
   * The model ids an API key can use, or null when that can't be told (offline, Anthropic
   * busy). Default: Anthropic's model list, which spends no tokens.
   */
  listModels?: (apiKey: string) => Promise<string[] | null>;
}

/** Anthropic's model list for a key: which models it can use. Null when it can't be read. */
export async function anthropicModelIds(apiKey: string): Promise<string[] | null> {
  try {
    const page = await new Anthropic({ apiKey, maxRetries: 0, timeout: 15_000 }).models.list({ limit: 100 });
    return page.data.map((m) => m.id);
  } catch {
    return null;
  }
}

/** How long a key's model list is trusted before it is asked again. */
export const MODEL_LIST_TTL_MS = 60 * 60_000;

/**
 * Strukt's three models, without the ones an API key can't use when Anthropic says so. Other
 * ways of reaching Claude (your CLI login, Bedrock, Vertex) don't tell, so they get all three.
 */
function modelLister(options: ClaudeProviderOptions, account: AccountReader): () => Promise<ModelInfo[]> {
  const list = options.listModels ?? anthropicModelIds;
  /** By key fingerprint, so a new key is asked at once. Unreadable lists aren't kept. */
  let known: { key: string; at: number; ids: string[] } | null = null;
  return async () => {
    const kind = authNow(options.auth).kind;
    // Your CLI login tells its models through the account probe: the last answer, refreshed in
    // the background so the menu never waits for it.
    if (kind === 'claude_cli') return usableModels(CLAUDE_MODELS, account.cached()?.models ?? null);
    if (kind !== 'api_key') return usableModels(CLAUDE_MODELS, null);
    const apiKey = await options.secrets.get(secretNamesOf(options).apiKey);
    if (!apiKey) return usableModels(CLAUDE_MODELS, null);
    const key = createHash('sha256').update(apiKey).digest('hex');
    if (!known || known.key !== key || Date.now() - known.at > MODEL_LIST_TTL_MS) {
      const ids = await list(apiKey);
      known = ids?.length ? { key, at: Date.now(), ids } : null;
    }
    return usableModels(CLAUDE_MODELS, known?.ids ?? null);
  };
}

/** How long an account probe's answer is used before it is read again. */
export const ACCOUNT_TTL_MS = 5 * 60_000;

export interface AccountReader {
  /** The account now: the cached answer while fresh, else a new probe. */
  read(): Promise<AgentAccount | null>;
  /** The last answer while fresh, starting a new probe in the background when it isn't. */
  cached(): AgentAccount | null;
}

const SIGNED_OUT: AgentAccount = { signedIn: false, source: null, plan: null, models: [], windows: [] };

/**
 * Reads the account with a probe (`account.ts`), one at a time, kept for `ACCOUNT_TTL_MS`. A
 * change in how Claude is reached reads it again.
 */
function accountReader(options: ClaudeProviderOptions): AccountReader {
  let known: { kind: string; at: number; account: AgentAccount | null } | null = null;
  let running: Promise<AgentAccount | null> | null = null;
  const fresh = () =>
    known && known.kind === authNow(options.auth).kind && Date.now() - known.at < ACCOUNT_TTL_MS
      ? known
      : null;

  async function probe(): Promise<AgentAccount | null> {
    const kind = authNow(options.auth).kind;
    let env: Record<string, string | undefined>;
    try {
      env = await agentEnv(options);
    } catch (error) {
      // No key saved: signed out, and nothing to start.
      if (isStruktError(error) && error.details?.agentError === 'auth') return SIGNED_OUT;
      return null;
    }
    let executable: string | undefined;
    try {
      ({ executable } = await claudeCodeFor(options));
    } catch {
      return null;
    }
    const sdkOptions = probeOptions(env, executable);
    sdkOptions.spawnClaudeCodeProcess = agentSpawn({});
    const account = await probeAccount((options.query ?? sdkQuery) as never, sdkOptions);
    known = { kind, at: Date.now(), account };
    return account;
  }

  const start = () => (running ??= probe().finally(() => (running = null)));
  return {
    read: async () => fresh()?.account ?? (await start()),
    cached: () => {
      const f = fresh();
      if (!f) void start();
      // A stale answer for the same way in beats none while the new one is read.
      return f?.account ?? (known?.kind === authNow(options.auth).kind ? known.account : null);
    },
  };
}

/**
 * The Claude Code binary a session runs (undefined: the SDK's own default).
 *
 * With your Claude CLI login and a Connect Claude token, Strukt runs its own copy of Claude Code
 * with that token: it speaks the SDK's protocol by construction, so an update to your CLI can't
 * break sessions. Without a token only your `claude` has a login, so Strukt runs it, after
 * checking its version is one the SDK speaks (ADR 0020).
 */
export async function claudeCodeFor(
  options: Pick<
    ClaudeProviderOptions,
    'secrets' | 'auth' | 'executable' | 'bundled' | 'claudeCodeVersion' | 'runCli' | 'account'
  >,
): Promise<{ executable?: string; own: boolean }> {
  const auth = authNow(options.auth);
  if (auth.kind !== 'claude_cli')
    return options.executable ? { executable: options.executable, own: false } : { own: true };
  const token = await options.secrets.get(secretNamesOf(options).token);
  const own = token ? (options.bundled ?? (() => bundledClaude()))() : null;
  if (own) return { executable: own, own: true };
  const needed =
    options.claudeCodeVersion === undefined ? bundledClaudeCodeVersion() : options.claudeCodeVersion;
  await checkClaudeCli(auth.executable, needed, options.runCli);
  return { executable: auth.executable, own: false };
}

/** Why a space's session didn't start with the Claude CLI login and no Connect Claude token. */
export const NO_SPACE_TOKEN =
  'Spaces sign in to Claude with Connect Claude. Connect Claude in Settings, under Connections, then send your message again.';

/** How long Stop waits for Claude Code to confirm, by default. */
export const INTERRUPT_TIMEOUT_MS = 10_000;

/** Stop wasn't confirmed in time, so the session was ended and its processes stopped. */
export class InterruptTimeoutError extends StruktError {
  constructor(ms: number) {
    super(
      'UNAVAILABLE',
      `Claude didn't confirm the stop within ${Math.round(ms / 1000)} seconds, so Strukt ended its session. Send your message again to go on.`,
      { details: { reason: 'interrupt_timeout' } },
    );
  }
}

/** How long streamed text gathers before it goes on as one delta. */
export const DELTA_COALESCE_MS = 40;

/** Tools a read-only session may never use. */
export const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash'] as const;

/**
 * Credentials and cloud switches Strukt sets itself, and code-host, tracker and registry
 * credentials the agent must never inherit (pushes and merges go through Strukt): inherited
 * copies are dropped. The daemon drops the same ones from the checks it runs (D19.4).
 */
export const AUTH_VARS = [
  'SSH_AUTH_SOCK',
  'LINEAR_API_KEY',
  'NPM_TOKEN',
  'NODE_AUTH_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'GITLAB_TOKEN',
  'GLAB_TOKEN',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'ANTHROPIC_VERTEX_PROJECT_ID',
  'CLOUD_ML_REGION',
];

export const CLAUDE_CAPABILITIES: AgentCapabilities = {
  preToolHook: true,
  permissionCallback: true,
  fork: true,
  mcp: true,
  subagents: true,
  effort: true,
  contextUsage: true,
  compact: true,
  sendNow: true,
  sandbox: true,
  skills: true,
  hostTools: true,
  rollback: true,
  promptSuggestions: true,
  attribution: true,
};

/**
 * Claude Code's own config keys that may come from the engine's env on purpose: where requests
 * go and how they sign in. The pins in `pin.ts` and `AUTH_VARS` govern them.
 */
const KEPT_CLAUDE_CODE_ENV: ReadonlySet<string> = new Set<string>([...ROUTE_ENV, ...CREDENTIAL_ENV]);

/**
 * True for a variable a running Claude Code session puts in its children's env: `CLAUDECODE`,
 * `CLAUDE_EFFORT` and its `CLAUDE_CODE_*` session ids, sockets and entry point. When the engine
 * starts from a Claude Code terminal (`pnpm dev` in one), a child `claude` that inherits them
 * acts as part of that session. Any other `CLAUDE_CODE_*` tuning in the engine's env (output
 * size, traffic, shell prefix) goes too: only what Strukt sets reaches the agent. Config keys in
 * `KEPT_CLAUDE_CODE_ENV` are not session state.
 */
export function isParentSessionVar(name: string): boolean {
  if (name === 'CLAUDECODE' || name === 'CLAUDE_EFFORT') return true;
  return name.startsWith('CLAUDE_CODE_') && !KEPT_CLAUDE_CODE_ENV.has(name);
}

/** Builds the agent process's environment. Exported for tests; the result holds the key. */
export async function agentEnv(
  options: Pick<ClaudeProviderOptions, 'secrets' | 'auth' | 'baseEnv' | 'account'>,
  extra: Readonly<Record<string, string>> = {},
): Promise<Record<string, string | undefined>> {
  const env: Record<string, string | undefined> = { ...(options.baseEnv ?? process.env) };
  for (const name of AUTH_VARS) delete env[name];
  // A parent Claude Code session's variables. Strukt's own (the scrub switch, the token, the
  // Bedrock and Vertex switches, a session's `extra`) are set after this.
  for (const name of Object.keys(env)) if (isParentSessionVar(name)) delete env[name];
  Object.assign(env, extra, SCRUB_ENV);
  const names = secretNamesOf(options);
  // Another account keeps its sessions, settings and caches in a folder of its own (D22.3).
  if (options.account) env.CLAUDE_CONFIG_DIR = options.account.configDir;
  const auth = authNow(options.auth);
  if (auth.kind === 'claude_cli') {
    // Your own `claude`. With a token from Connect Claude it signs in with that, which works in
    // a space's sandbox. Without one it uses its own login, which only works outside it (Home).
    const token = await options.secrets.get(names.token);
    if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token;
    // Another account has no CLI login of its own: its folder is new. It needs its token.
    else if (options.account)
      throw new StruktError('UNAVAILABLE', accountNeedsToken(options.account.name), {
        details: { agentError: 'auth' },
      });
  } else if (auth.kind === 'api_key') {
    const key = await options.secrets.get(names.apiKey);
    if (!key)
      throw new StruktError(
        'UNAVAILABLE',
        'Claude needs an Anthropic API key. Add one in Settings, under Connections.',
        { details: { agentError: 'auth' } },
      );
    env.ANTHROPIC_API_KEY = key;
  } else if (auth.kind === 'bedrock') {
    env.CLAUDE_CODE_USE_BEDROCK = '1';
    env.AWS_REGION = auth.region;
    if (auth.profile) env.AWS_PROFILE = auth.profile;
  } else {
    env.CLAUDE_CODE_USE_VERTEX = '1';
    env.ANTHROPIC_VERTEX_PROJECT_ID = auth.projectId;
    env.CLOUD_ML_REGION = auth.region;
  }
  return env;
}

/**
 * The flag-layer attribution: with co-authoring off, Claude adds no Co-Authored-By line to its
 * commits and no credit or session link to PR descriptions. The flag layer outranks a repo's
 * own `.claude/settings.json`. On: Claude's own default.
 */
export function attributionSettings(coAuthor: boolean): Settings {
  if (coAuthor) return {};
  return { attribution: { commit: '', pr: '', sessionUrl: false }, includeCoAuthoredBy: false };
}

/** The Agent SDK options for a session, without the environment. */
export function sessionSdkOptions(
  opts: SessionOptions,
  executable?: string,
  backend: ModelBackend = { kind: 'api_key' },
): Options {
  const options: Options = {
    cwd: opts.cwd,
    model: backendModelId(opts.model, backend),
    effort: opts.effort ?? claudeModel(opts.model)?.defaultEffort ?? 'medium',
    includePartialMessages: true,
    // Claude decides when to think, and the timeline shows a summary of it.
    thinking: { type: 'adaptive', display: 'summarized' },
    // A PR checkout's .claude/ is its author's: its hooks would run as soon as the session starts.
    settingSources: opts.untrustedFolder ? [] : ['project'],
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      ...(opts.instructions ? { append: opts.instructions } : {}),
    },
    // Edits are allowed; commands wait for the policy guard's approvals (D7).
    // With a permit, every call goes through Strukt's guard (edits too); without one, edits are
    // accepted and anything else is refused by the SDK's own prompt-less default.
    permissionMode: opts.readOnly ? 'plan' : opts.toolPermit ? 'default' : 'acceptEdits',
  };
  if (opts.toolPermit) Object.assign(options, permitOptions(opts.toolPermit));
  if (opts.readOnly) options.disallowedTools = [...WRITE_TOOLS];
  // Only the MCP servers Strukt hands over run: a repo's own .mcp.json or the user's Claude
  // settings never start a server you didn't confirm in Strukt.
  options.strictMcpConfig = true;
  // Home: only Strukt's own tools, no files, shell or web. Sub-agents, when allowed, use the same.
  if (opts.hostTools?.only) options.tools = opts.subagents?.max ? ['Agent'] : [];
  if (opts.subagents) {
    if (opts.subagents.max <= 0) {
      options.disallowedTools = [...(options.disallowedTools ?? []), ...SUBAGENT_TOOL_NAMES];
    } else if (opts.subagents.explore) {
      // Searching and reading goes to a smaller model (ADR 0039); edits and judgment stay here.
      const { model, effort } = opts.subagents.explore;
      options.agents = {
        Explore: {
          description:
            'Searches and reads: finds files, reads code and logs, and reports back a short summary. Use it for lookups whose answer you can check. It never edits.',
          prompt:
            'You look things up for another agent. Search and read what you need, then answer with a short summary: what you found, with file paths and line numbers. Change nothing.',
          model: backendModelId(model, backend),
          ...(effort ? { effort } : {}),
          ...(opts.hostTools?.only ? {} : { tools: [...EXPLORE_TOOLS] }),
          disallowedTools: [...FILE_EDIT_TOOLS, ...SUBAGENT_TOOL_NAMES],
        },
      };
    }
  }
  if (opts.resume) options.resume = opts.resume;
  if (opts.resume && opts.fork) options.forkSession = true;
  // Rollback (D22.1): the fork keeps the earlier session up to this point and nothing after it.
  if (opts.resume && opts.fork && opts.resumeAt) options.resumeSessionAt = opts.resumeAt;
  // A suggested next message after each turn (D22.4). Claude Code leaves it out on the first
  // turn, after errors and in plan mode.
  if (opts.promptSuggestions) options.promptSuggestions = true;
  if (executable) options.pathToClaudeCodeExecutable = executable;
  return options;
}

/** Claude Code's tool that starts a sub-agent, under its current and earlier name. */
const SUBAGENT_TOOL_NAMES = ['Agent', 'Task'] as const;

/** The tools that change files. */
const FILE_EDIT_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'] as const;

/** What a searching sub-agent may use. Its commands still pass the guard. */
const EXPLORE_TOOLS = ['Read', 'Grep', 'Glob', 'Bash'] as const;

/** Where macOS keeps `sandbox-exec`. */
export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/**
 * Starts Claude Code under a Seatbelt profile. The Agent SDK lets a host spawn the process
 * itself (`spawnClaudeCodeProcess`); this runs the same command and arguments through
 * `sandbox-exec -p <profile>`, so every tool the agent runs inherits the sandbox.
 */
export function sandboxedSpawn(
  profile: string,
  onStderr?: (line: string) => void,
): (o: SpawnOptions) => SpawnedProcess {
  return agentSpawn({ profile, ...(onStderr ? { onStderr } : {}) });
}

/**
 * Starts Claude Code for a session: in a process group of its own with a watcher that stops
 * the group when the daemon goes (`reap.ts`), under `sandbox-exec` when there is a profile,
 * and with Strukt's MCP servers on a pipe (fd 3) when there are any, so their secrets never
 * appear in the process's arguments (F-SEC-1). The MCP pipe is written once and closed.
 * When the agent exits, the rest of its group (MCP servers it started) is stopped too.
 */
export function agentSpawn(o: {
  profile?: string;
  /** The `--mcp-config` text, secrets included (`mcpConfigText`). */
  mcpConfig?: string;
  onStderr?: (line: string) => void;
  /** Called with each process started, so the session can stop its group. */
  onSpawn?: (child: ChildProcess) => void;
}): (s: SpawnOptions) => SpawnedProcess {
  return (s) => {
    const args = [...s.args, ...(o.mcpConfig ? MCP_CONFIG_ARGS : [])];
    const [agent, agentArgs] =
      o.profile === undefined ? [s.command, args] : [SANDBOX_EXEC, ['-p', o.profile, s.command, ...args]];
    const [command, argv] = reaperArgv(agent, agentArgs);
    const stdio: ('pipe' | 'ignore')[] = ['pipe', 'pipe', 'pipe', 'ignore', 'pipe'];
    if (o.mcpConfig) stdio[MCP_CONFIG_FD] = 'pipe';
    const child = spawn(command, argv, { cwd: s.cwd, env: s.env, stdio, signal: s.signal, detached: true });
    // The daemon's end of the lifeline: held open, never written. It closes with the daemon.
    const lifeline = child.stdio[LIFELINE_FD] as Writable | null;
    lifeline?.on('error', () => {});
    child.once('exit', () => {
      killGroup(child.pid);
      lifeline?.destroy();
    });
    if (o.mcpConfig) {
      const pipe = child.stdio[MCP_CONFIG_FD] as Writable | null;
      // A process that exits before reading closes the pipe: that is not the session's error.
      pipe?.on('error', () => {});
      pipe?.end(o.mcpConfig);
    }
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (chunk: string) => {
      if (o.onStderr) for (const line of chunk.split('\n')) if (line) o.onStderr(line);
    });
    o.onSpawn?.(child);
    return child as SpawnedProcess;
  };
}

/** An error as an event, with the code Strukt's own errors carry (`details.agentError`). */
export function errorEvent(error: unknown): Extract<AgentEvent, { type: 'error' }> {
  const message = error instanceof Error ? error.message : String(error);
  const code = isStruktError(error) ? error.details?.agentError : undefined;
  return { type: 'error', message, ...(isAgentErrorCode(code) ? { code } : {}) };
}

/**
 * The id of a message in the session's main conversation (Claude Code's transcript chain): the
 * agent's messages and the tool results it got, not a subagent's. A rollback continues from the
 * last one of a turn (`resumeSessionAt`).
 */
export function chainEntry(message: SDKMessage): string | undefined {
  if (message.type !== 'assistant' && message.type !== 'user') return undefined;
  if (message.parent_tool_use_id) return undefined;
  return typeof message.uuid === 'string' && message.uuid ? message.uuid : undefined;
}

const toSdkUser = (text: string, now?: boolean): SDKUserMessage => ({
  type: 'user',
  message: { role: 'user', content: text },
  parent_tool_use_id: null,
  ...(now ? { priority: 'now' as const } : {}),
});

class ClaudeSession implements AgentSession {
  readonly events = new AsyncQueue<AgentEvent>();
  readonly sessionId: Promise<string>;
  readonly #input = new AsyncQueue<SDKUserMessage>();
  readonly #ready: Promise<Query | null>;
  #resolveId!: (id: string) => void;
  #interrupting = false;
  #closed = false;
  /** The Claude Code process, once started: its pid leads its process group. */
  #child: ChildProcess | null = null;
  /** Claude Code's stderr until its first message, to say why it didn't start. */
  readonly #tail = new LineTail();
  #started = false;
  /** Limits and coded errors already reported in this turn. */
  readonly #problems = new Set<string>();
  #executable: string | undefined;
  /** Streamed text not yet sent on (`#delta`). */
  #pending = '';
  #deltaTimer: ReturnType<typeof setTimeout> | undefined;
  /** What each queued input is, so the result of a /compact we sent isn't taken for a turn's. */
  readonly #inputs: ('turn' | 'compact')[] = [];
  /** The running totals reported so far; results charge only what they add. */
  #mark: UsageTotals = { usage: {}, costUsd: 0 };
  /** The last message of the main conversation: where a rollback can continue from (D22.1). */
  #lastEntry: string | undefined;

  /** Where the session's models run, read once at start: Bedrock takes its own model ids. */
  readonly #backend: ModelBackend;

  readonly #interruptMs: number;
  readonly #tap: ((message: SDKMessage) => void) | undefined;

  constructor(provider: ClaudeProviderOptions, opts: SessionOptions) {
    this.#backend = authNow(provider.auth);
    this.#tap = provider.onSdkMessage;
    this.#interruptMs = provider.interruptTimeoutMs ?? INTERRUPT_TIMEOUT_MS;
    if (opts.usageBaseline) this.#mark = opts.usageBaseline;
    this.sessionId = new Promise((resolve) => (this.#resolveId = resolve));
    // Callers that never wait for the id must not see an unhandled rejection.
    this.sessionId.catch(() => {});
    this.#ready = this.#start(provider, opts);
  }

  /** Set for a sandboxed session on your own Claude folder (claudeConfigGuard.ts). */
  #claudeConfig: ClaudeConfigSnapshot | null = null;
  /** The session's MCP servers as given, and Strukt's own tool server: refreshMcpServers sends both. */
  #mcpSpecs: SessionOptions['mcpServers'];
  #hostServer: { name: string; server: unknown } | undefined;
  #secrets: ClaudeProviderOptions['secrets'] | undefined;
  #guardClaudeConfig() {
    if (!this.#claudeConfig) return;
    try {
      if (restoreClaudeConfig(this.#claudeConfig))
        this.events.push({
          type: 'notice',
          message:
            "Something in this space changed ~/.claude.json's MCP servers, folder trust or allowed tools. Strukt put them back.",
        });
    } catch {
      // A file Claude is writing right now: the next turn looks again.
    }
  }

  async #start(provider: ClaudeProviderOptions, opts: SessionOptions): Promise<Query | null> {
    let q: Query;
    try {
      // A missing folder fails the spawn, which the SDK reports as a broken binary.
      if (!provider.query && !existsSync(opts.cwd))
        throw new Error(`The folder Claude runs in is missing: ${opts.cwd}`);
      const env = await agentEnv(provider, { ...opts.env, ...opts.sandbox?.env });
      // Your own ~/.claude.json is in the agent's reach (Claude Code writes it): note the keys
      // that run programs or trust folders, to put back if a turn changes them.
      if (opts.sandbox && !provider.account && !env.CLAUDE_CONFIG_DIR)
        this.#claudeConfig = snapshotClaudeConfig();
      // Your CLI's own login can't be read in a space's sandbox (ADR 0020, point 7), so a space
      // without the Connect Claude token would only fail with the CLI's sign-in error.
      if (opts.sandbox && authNow(provider.auth).kind === 'claude_cli' && !env.CLAUDE_CODE_OAUTH_TOKEN)
        throw new StruktError('UNAVAILABLE', NO_SPACE_TOKEN, { details: { agentError: 'auth' } });
      // A repo's .claude/settings.json can't move where prompts and the sign-in go (pin.ts).
      const conflicts = projectEnvConflicts(opts.cwd, env);
      if (conflicts.length) throw new StruktError('UNAVAILABLE', projectEnvRefusal(conflicts));
      const { executable } = await claudeCodeFor(provider);
      this.#executable = executable;
      const options = sessionSdkOptions(opts, executable, this.#backend);
      options.env = env;
      options.settings = {
        ...pinnedSettings(env),
        ...attributionSettings(opts.coAuthor === true),
        ...(opts.untrustedFolder ? { disableAllHooks: true } : {}),
      };
      // In a space's sandbox, a command that fails on a key, a token or a blocked write comes back
      // with what to do instead, so Claude doesn't try it again (shellHints.ts).
      if (opts.sandbox) withShellHints(options, homedir());
      const onStderr = (line: string) => {
        if (!this.#started) this.#tail.push(line);
        provider.onStderr?.(line);
      };
      if (opts.skills?.length) options.plugins = [skillsPlugin(opts.skills)];
      // Strukt's MCP servers go on a pipe, not in `options.mcpServers`: the SDK would put them,
      // secrets and all, in the process's arguments (F-SEC-1).
      let mcpConfig: string | undefined;
      if (opts.mcpServers && Object.keys(opts.mcpServers).length) {
        const { servers, missing } = await sdkMcpServers(opts.mcpServers, provider.secrets);
        if (Object.keys(servers).length) mcpConfig = mcpConfigText(servers);
        for (const m of missing)
          provider.onStderr?.(
            `MCP server ${m.server} left out: its secret ${m.secret} is not in the Keychain`,
          );
      }
      this.#mcpSpecs = opts.mcpServers;
      this.#secrets = provider.secrets;
      if (opts.hostTools?.tools.length) {
        const { server, allowed } = hostToolServer(opts.hostTools);
        this.#hostServer = { name: opts.hostTools.server, server };
        options.mcpServers = { ...options.mcpServers, [opts.hostTools.server]: server };
        options.allowedTools = [...(options.allowedTools ?? []), ...allowed];
      }
      // Every session starts in a group of its own that goes with the daemon (reap.ts).
      options.spawnClaudeCodeProcess = agentSpawn({
        ...(opts.sandbox ? { profile: opts.sandbox.profile } : {}),
        ...(mcpConfig ? { mcpConfig } : {}),
        onStderr,
        onSpawn: (child) => (this.#child = child),
      });
      q = (provider.query ?? sdkQuery)({ prompt: this.#input, options });
    } catch (error) {
      this.events.push(errorEvent(error));
      this.events.end();
      return null;
    }
    void this.#pump(q);
    return q;
  }

  async #pump(q: Query) {
    try {
      for await (const message of q as AsyncIterable<SDKMessage>) {
        this.#started = true;
        try {
          this.#tap?.(message);
        } catch {
          // A recorder that fails never ends the session.
        }
        if ('session_id' in message && message.session_id) this.#resolveId(message.session_id);
        const entry = chainEntry(message);
        if (entry) this.#lastEntry = entry;
        if (message.type === 'result' && this.#inputs.shift() === 'compact') continue;
        const interrupted = message.type === 'result' && this.#interrupting;
        if (message.type === 'result') this.#interrupting = false;
        for (const event of mapSdkMessage(message, interrupted)) {
          if (event.type === 'delta') {
            this.#delta(event.text);
            continue;
          }
          this.#flushDelta();
          // One card per problem in a turn: the assistant frame and the result can both say it.
          if (event.type === 'usage_limit' || event.type === 'error') {
            const key = event.type === 'usage_limit' ? 'limit' : `error:${event.code ?? ''}`;
            if (event.type === 'usage_limit' || event.code) {
              if (this.#problems.has(key)) continue;
              this.#problems.add(key);
            }
          }
          if (event.type === 'result') {
            this.#problems.clear();
            this.#guardClaudeConfig();
            const charged = chargeIncrease(this.#mark, { usage: event.usage, costUsd: event.costUsd ?? 0 });
            this.#mark = charged.mark;
            event.usage = charged.usage;
            event.costUsd = charged.costUsd;
            event.totals = charged.mark;
            if (this.#lastEntry) event.resumeAt = this.#lastEntry;
          }
          this.events.push(event);
        }
      }
      this.#flushDelta();
      // Ended before saying anything: it didn't start.
      if (!this.#started && !this.#closed && this.#tail.lines.length)
        this.events.push(this.#startupError(new Error('Claude Code ended before it started.')));
    } catch (error) {
      this.#flushDelta();
      if (!this.#closed) this.events.push(this.#started ? errorEvent(error) : this.#startupError(error));
    } finally {
      this.events.end();
    }
  }

  /**
   * Streamed text gathers for `DELTA_COALESCE_MS` and goes on as one delta, so a fast stream
   * doesn't wake the engine once per token. Any other event sends what has gathered first.
   */
  #delta(text: string) {
    this.#pending += text;
    this.#deltaTimer ??= setTimeout(() => this.#flushDelta(), DELTA_COALESCE_MS);
  }

  #flushDelta() {
    if (this.#deltaTimer) clearTimeout(this.#deltaTimer);
    this.#deltaTimer = undefined;
    if (!this.#pending) return;
    const text = this.#pending;
    this.#pending = '';
    this.events.push({ type: 'delta', text });
  }

  #startupError(error: unknown): Extract<AgentEvent, { type: 'error' }> {
    const failure = startupFailure(error, this.#tail.lines, this.#executable);
    return { type: 'error', message: failure.message, ...(failure.code ? { code: failure.code } : {}) };
  }

  async #query(): Promise<Query> {
    const q = await this.#ready;
    if (!q) throw new StruktError('UNAVAILABLE', 'The Claude session did not start.');
    return q;
  }

  send(message: { text: string; now?: boolean }): void {
    this.#push(message.text, message.now, 'turn');
  }

  #push(text: string, now: boolean | undefined, kind: 'turn' | 'compact') {
    if (this.#closed) throw new StruktError('CONFLICT', 'This session is closed.');
    // A Send now message joins the running turn and has no result of its own.
    if (!now) this.#inputs.push(kind);
    this.#input.push(toSdkUser(text, now));
  }

  /**
   * Stops the running turn. Claude Code confirms a stop; when it doesn't within the timeout,
   * the session is ended, its process group stopped, and the stop fails with
   * `InterruptTimeoutError`. The next message starts a session that resumes this one.
   */
  async interrupt(): Promise<void> {
    this.#interrupting = true;
    const q = await this.#query();
    const ms = this.#interruptMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), ms)));
    try {
      if ((await Promise.race([q.interrupt().then(() => 'ok' as const), late])) === 'ok') return;
    } finally {
      clearTimeout(timer);
    }
    this.#closed = true;
    this.#input.end();
    const pid = this.#child?.pid;
    killGroup(pid, 'SIGTERM');
    setTimeout(() => killGroup(pid, 'SIGKILL'), REAP_GRACE_S * 1000).unref();
    q.close();
    this.events.end();
    throw new InterruptTimeoutError(ms);
  }

  async setModel(model: string, effort?: Effort): Promise<void> {
    const q = await this.#query();
    await q.setModel(backendModelId(model, this.#backend));
    if (effort) await q.applyFlagSettings({ effortLevel: effort });
  }

  async contextUsage(): Promise<ContextUsage> {
    const usage = await (await this.#query()).getContextUsage();
    return { used: usage.totalTokens, window: usage.maxTokens };
  }

  /**
   * Gives Claude Code these servers again with the secrets read now (a refreshed OAuth token).
   * `setMcpServers` replaces the in-process servers too, so Strukt's own tool server goes with them.
   */
  async refreshMcpServers(serverIds: readonly string[]): Promise<void> {
    if (this.#closed || !this.#mcpSpecs || !this.#secrets) return;
    const specs = Object.fromEntries(Object.entries(this.#mcpSpecs).filter(([id]) => serverIds.includes(id)));
    if (!Object.keys(specs).length) return;
    const { servers } = await sdkMcpServers(specs, this.#secrets);
    if (!Object.keys(servers).length) return;
    const q = await this.#query();
    await q.setMcpServers({
      ...servers,
      ...(this.#hostServer ? { [this.#hostServer.name]: this.#hostServer.server as McpServerConfig } : {}),
    });
  }

  /** Claude Code compacts on its /compact command. Its result is not reported as a turn. */
  async compact(): Promise<void> {
    this.#push('/compact', false, 'compact');
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#input.end();
    const q = await this.#ready;
    q?.close();
    // The SDK stops the agent; anything it started in its group goes with it.
    killGroup(this.#child?.pid);
    this.events.end();
  }
}

/** Claude through the Agent SDK: Claude Code's harness, tools, sessions and hooks. */
export function createClaudeProvider(options: ClaudeProviderOptions): AgentProvider {
  const account = accountReader(options);
  const other = options.account;
  return {
    id: other ? claudeAccountAgent(other.id) : CLAUDE_AGENT,
    displayName: other ? claudeAccountLabel(other.name) : 'Claude',
    capabilities: CLAUDE_CAPABILITIES,
    models: modelLister(options, account),
    // Sign-in, models and the plan's windows, read by starting Claude Code with nothing to do.
    account: () => account.read(),
    // API keys, Bedrock and Vertex are billed per use: no usage limit to wait for, only short
    // rate limits (D16.5).
    plan: () => planOf(authNow(options.auth)),
    startSession: (opts) => new ClaudeSession(options, opts),
    // Claude Code in a terminal picks the same session up where Strukt left it. Another
    // account's sessions live in its own folder, which your terminal's claude doesn't sign in to.
    ...(other ? {} : { takeOverCommand: (sessionId: string) => ['claude', '--resume', sessionId] }),
  };
}

/** The plan each way of reaching Claude has. */
export function planOf(auth: ClaudeAuth): UsagePlan {
  // Your Claude plan has usage limits: Strukt waits for them like Claude Code does.
  if (auth.kind === 'claude_cli') return { limited: true, label: 'Your Claude plan, through the Claude CLI' };
  const label = {
    api_key: 'Anthropic API key, billed per use',
    bedrock: 'Amazon Bedrock, billed per use',
    vertex: 'Google Vertex AI, billed per use',
  }[auth.kind];
  return { limited: false, label };
}
