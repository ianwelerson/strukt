/**
 * Codex as an agent provider (D25), over `codex app-server`'s JSON-RPC on stdio (protocol v2,
 * codex-cli 0.173.0). Each session starts its own app-server under Strukt's sandbox, signs in
 * with the key from the Keychain over the protocol (never in a file or an argument), hands over
 * MCP servers and Strukt's tools in the thread's config, and opens a thread: `thread/start`, or
 * `thread/resume` and `thread/fork` for an earlier one. Turns go through `turn/start`, Stop through
 * `turn/interrupt`, Send now through `turn/steer` and Compact through `thread/compact/start`.
 * Approvals go to the tool permit (D25.5). Items map to Strukt's events and Codex's token reports
 * to usage, priced from the price list (D25.8).
 */
import {
  AsyncQueue,
  cleanEnv,
  EFFORTS,
  type AgentAccount,
  type AgentErrorCode,
  type AgentEvent,
  type AgentProvider,
  type AgentSession,
  type ContextUsage,
  type Effort,
  type McpServerSpec,
  type ModelInfo,
  type ModelPrice,
  type SecretSource,
  type SessionOptions,
  type TokenUsage,
  type UsagePlan,
  type UserMessage,
} from '@strukt/providers';
import {
  hostEndpointHandover,
  proxyMcpServer,
  serveHostTools,
  serveSessionHostTools,
  type HostEndpoint,
  type ProxiedServer,
  type ProxyOptions,
  type SessionHostTools,
  type ShimCommand,
} from '@strukt/providers/host-endpoint';
import { accessSync, constants, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  accountWindows,
  errorEvent,
  NO_TOKENS,
  rateLimitEvents,
  resultOf,
  signInMessage,
  tokensOf,
  toolOf,
  usageSince,
} from './map';
import {
  answerElicitation,
  answerQuestions,
  decideCommand,
  decideFileChange,
  decidePermissions,
  type ApprovalContext,
} from './permit';
import { spawnCodex, type CodexProcess, type SpawnCodex } from './process';
import {
  appServerArgs,
  CODEX_CAPABILITIES,
  CODEX_COMMAND,
  CODEX_ID,
  CODEX_KEY_SECRET,
  CODEX_NAME,
  MIN_CODEX_VERSION,
  versionAtLeast,
  versionOf,
} from './profile';
import {
  INITIALIZED,
  METHODS,
  NOTIFICATIONS,
  SERVER_REQUESTS,
  type AccountReadResult,
  type CommandApprovalParams,
  type ElicitationParams,
  type FileChangeApprovalParams,
  type FileUpdateChange,
  type InitializeResult,
  type ModelListResult,
  type PermissionsApprovalParams,
  type RateLimitSnapshot,
  type SandboxPolicy,
  type ThreadItem,
  type ThreadParams,
  type ThreadResult,
  type TokenUsageNotification,
  type Turn,
  type TurnError,
  type UserInputParams,
} from './protocol';
import { CodexRpcError, connect, type Connection } from './rpc';

/** The model id that leaves the choice to Codex. */
export const CODEX_DEFAULT_MODEL = 'default';
/** Context assumed for a model until Codex reports its size. */
export const UNKNOWN_CONTEXT = 200_000;
/** How long Stop waits for Codex to end its turn before stopping it. */
export const CANCEL_WAIT_MS = 10_000;
/** How long Compact waits for Codex to say it is done. */
export const COMPACT_WAIT_MS = 180_000;
/** How long the model list and the account stay fresh. */
const MODELS_FRESH_MS = 10 * 60_000;
const ACCOUNT_FRESH_MS = 60_000;

export interface CodexProviderOptions {
  /** The Keychain: the OpenAI key is read at each start (D25.6). */
  secrets: SecretSource;
  /** The program: a full path, or a name on the PATH. Default `codex`. */
  command?: string;
  /** Arguments before Strukt's own (tests start the fake app-server with Node). */
  commandArgs?: readonly string[];
  /** The engine's environment; secrets in it are dropped. Default: the process's. */
  baseEnv?: Readonly<Record<string, string | undefined>>;
  /** Starts the app-server. Tests pass a fake. */
  spawn?: SpawnCodex;
  /** How Codex starts Strukt's stdio shim (D23.3). */
  shim?: ShimCommand;
  /** Where host tool endpoints go (tests). */
  endpointRoot?: string;
  /** Connects to one of your MCP servers for Strukt to serve (tests pass a fake). */
  proxy?: (name: string, spec: McpServerSpec, o: ProxyOptions) => Promise<ProxiedServer>;
  clientVersion?: string;
  /** A model's price from the price list (D24.4). */
  price?: (model: string) => ModelPrice | undefined;
  /** The oldest CLI version Strukt drives. Default `MIN_CODEX_VERSION`. */
  minVersion?: string;
  /** Every message both ways, for a replay recording (D25.9). The caller redacts it. */
  record?: (dir: 'to_server' | 'from_server', message: unknown) => void;
}

/** An error starting Codex, with what it is about. */
export class CodexStartError extends Error {
  readonly code: AgentErrorCode;
  constructor(code: AgentErrorCode, message: string) {
    super(message);
    this.name = 'CodexStartError';
    this.code = code;
  }
}

const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Strukt's effort as Codex names it: `max` is Codex's `xhigh`. */
const effortFor = (effort: Effort | undefined): string | null =>
  effort ? (effort === 'max' ? 'xhigh' : effort) : null;

/** The configs Codex takes for Strukt's MCP servers (`mcp_servers`), with secrets read now (D25.7). */
export async function mcpServersFor(
  specs: Readonly<Record<string, McpServerSpec>> | undefined,
  secrets: SecretSource,
): Promise<Record<string, Record<string, unknown>>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, spec] of Object.entries(specs ?? {})) {
    if (spec.transport === 'stdio') {
      const env = { ...spec.env };
      for (const [k, secret] of Object.entries(spec.secretEnv)) {
        const value = await secrets.get(secret);
        if (value) env[k] = value;
      }
      out[name] = { command: spec.command, args: [...spec.args], env };
      continue;
    }
    // Codex reaches MCP servers over streamable HTTP, not the older SSE transport.
    if (spec.transport !== 'http') continue;
    const headers = { ...spec.headers };
    for (const [h, s] of Object.entries(spec.secretHeaders)) {
      const value = await secrets.get(s.secret);
      if (value) headers[h] = `${s.prefix ?? ''}${value}`;
    }
    out[name] = { url: spec.url, http_headers: headers };
  }
  return out;
}

const runnable = (file: string) => {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The program's full path: as given when it is one, else the first on the PATH. Null when none. */
export function findExecutable(command: string, pathVar: string): string | null {
  if (command.includes('/')) return runnable(command) ? command : null;
  for (const dir of pathVar.split(':').filter(Boolean)) {
    const full = path.join(dir, command);
    if (runnable(full)) return full;
  }
  return null;
}

/** A started app-server: the process, its connection and what it said in `initialize`. */
interface Server {
  proc: CodexProcess;
  conn: Connection;
  init: InitializeResult;
  version: string | null;
  /** How it is signed in: the key from the Keychain, or Codex's own sign-in. */
  auth: 'key' | 'own';
  /** Resolves when the process exits. */
  exited: Promise<string>;
}

/**
 * Starts an app-server, says hello and signs in with the Keychain's key when there is one. With
 * `requireSignIn`, a Codex that isn't signed in either way fails here, before a thread opens.
 */
async function openServer(
  options: CodexProviderOptions,
  at: { cwd: string; env: Record<string, string>; profile?: string; requireSignIn: boolean },
): Promise<Server> {
  const command = options.command ?? CODEX_COMMAND;
  if (!options.spawn && !findExecutable(command, at.env.PATH ?? ''))
    throw new CodexStartError(
      'unknown',
      `${CODEX_NAME} isn’t installed. Install the Codex CLI, then start the chat again.`,
    );
  const key = await options.secrets.get(CODEX_KEY_SECRET).catch(() => undefined);
  const proc = (options.spawn ?? spawnCodex)({
    command,
    args: [...(options.commandArgs ?? []), ...appServerArgs(Boolean(key))],
    cwd: at.cwd,
    env: at.env,
    ...(at.profile ? { profile: at.profile } : {}),
  });
  const conn = connect(proc.stdout, proc.stdin, options.record ? { record: options.record } : {});
  const exited = new Promise<string>((resolve) => {
    const said = () => proc.stderr().at(-1)?.slice(0, 300);
    proc.child.once('exit', (code, signal) => {
      const tail = said();
      resolve(`${CODEX_NAME} stopped (${signal ?? `exit ${code}`})${tail ? `: ${tail}` : ''}.`);
    });
    proc.child.once('error', (e) =>
      resolve(
        (e as NodeJS.ErrnoException).code === 'ENOENT'
          ? `${CODEX_NAME} isn’t installed. Install the Codex CLI, then turn it on again.`
          : `${CODEX_NAME} didn’t start: ${e.message}`,
      ),
    );
  });
  const orExit = async <T>(p: Promise<T>): Promise<T> =>
    Promise.race([
      p,
      exited.then((why) => {
        throw new CodexStartError('unknown', why);
      }),
    ]);
  try {
    const init = await orExit(
      conn.request<InitializeResult>(METHODS.initialize, {
        clientInfo: { name: 'strukt', title: 'Strukt', version: options.clientVersion ?? '0.0.0' },
        capabilities: { experimentalApi: false },
      }),
    );
    conn.notify(INITIALIZED, {});
    const version = versionOf(init.userAgent);
    const min = options.minVersion ?? MIN_CODEX_VERSION;
    if (version && !versionAtLeast(version, min))
      throw new CodexStartError(
        'cli_version',
        `${CODEX_NAME} ${version} is too old for Strukt. Update the Codex CLI to ${min} or later.`,
      );
    if (key) {
      // D25.6: the key goes over the protocol and stays in Codex's memory (ephemeral store).
      await orExit(conn.request(METHODS.accountLogin, { type: 'apiKey', apiKey: key }));
    } else if (at.requireSignIn) {
      const account = await orExit(
        conn.request<AccountReadResult>(METHODS.accountRead, { refreshToken: false }),
      );
      if (account.requiresOpenaiAuth && !account.account)
        throw new CodexStartError('auth', signInMessage(CODEX_NAME));
    }
    return { proc, conn, init, version, auth: key ? 'key' : 'own', exited };
  } catch (error) {
    conn.close();
    proc.stop();
    if (error instanceof CodexRpcError && /auth|api key|unauthori[sz]ed|401/i.test(error.message))
      throw new CodexStartError('auth', signInMessage(CODEX_NAME));
    throw error;
  }
}

export interface CodexProvider extends AgentProvider {
  /** The CLI version the last start reported, once one ran. */
  lastVersion(): string | null;
}

export function createCodexProvider(options: CodexProviderOptions): CodexProvider {
  let window = UNKNOWN_CONTEXT;
  let version: string | null = null;
  let auth: 'key' | 'own' | null = null;
  /** Models from `model/list`, newest read. */
  let listed: { at: number; models: ModelListResult['data'] } | null = null;
  let listing: Promise<void> | null = null;
  let account: { at: number; value: AgentAccount | null } | null = null;

  const env = () => cleanEnv(options.baseEnv ?? process.env);

  /** Runs `fn` against a short-lived app-server in a scratch folder: no thread, no tokens. */
  async function probe<T>(fn: (s: Server) => Promise<T>): Promise<T> {
    const cwd = mkdtempSync(path.join(tmpdir(), 'strukt-codex-'));
    let server: Server | null = null;
    try {
      server = await openServer(options, { cwd, env: env(), requireSignIn: false });
      version = server.version ?? version;
      auth = server.auth;
      return await fn(server);
    } finally {
      server?.conn.close();
      server?.proc.stop();
      rmSync(cwd, { recursive: true, force: true });
    }
  }

  async function refreshModels(): Promise<void> {
    if (listed && Date.now() - listed.at < MODELS_FRESH_MS) return;
    listing ??= probe((s) => s.conn.request<ModelListResult>(METHODS.modelList, { includeHidden: false }))
      .then((r) => void (listed = { at: Date.now(), models: r.data.filter((m) => !m.hidden) }))
      .catch(() => void (listed = { at: Date.now(), models: listed?.models ?? [] }))
      .finally(() => (listing = null));
    await listing;
  }

  const hooks: SessionHooks = {
    learn: (size) => {
      if (size) window = size;
    },
    started: (s) => {
      version = s.version ?? version;
      auth = s.auth;
    },
  };

  return {
    id: CODEX_ID,
    displayName: CODEX_NAME,
    capabilities: CODEX_CAPABILITIES,
    lastVersion: () => version,
    async models(): Promise<ModelInfo[]> {
      await refreshModels();
      const models = listed?.models ?? [];
      const out: ModelInfo[] = models.map((m) => {
        const efforts = EFFORTS.filter((e) =>
          m.supportedReasoningEfforts.some((s) => s.reasoningEffort === effortFor(e)),
        );
        const price = options.price?.(m.model);
        const effort = EFFORTS.find((e) => effortFor(e) === m.defaultReasoningEffort);
        return {
          id: m.model,
          label: m.displayName || m.model,
          efforts,
          ...(effort && efforts.includes(effort) ? { defaultEffort: effort } : {}),
          contextWindow: window,
          ...(price ? { price } : {}),
          ...(m.isDefault ? { default: true } : {}),
        };
      });
      if (!out.length)
        return [
          {
            id: CODEX_DEFAULT_MODEL,
            label: `${CODEX_NAME}’s default`,
            efforts: [],
            contextWindow: window,
            default: true,
          },
        ];
      // One default: Codex's, else the first it lists.
      const def = out.findIndex((m) => m.default);
      return out.map((m, i) => ({ ...m, default: i === (def < 0 ? 0 : def) }));
    },
    plan(): UsagePlan {
      return auth === 'key'
        ? { limited: false, label: 'OpenAI API key, billed per use' }
        : { limited: true, label: `${CODEX_NAME}’s own sign-in` };
    },
    async account(): Promise<AgentAccount | null> {
      if (account && Date.now() - account.at < ACCOUNT_FRESH_MS) return account.value;
      let value: AgentAccount | null;
      try {
        value = await probe(async (s) => {
          const a = await s.conn.request<AccountReadResult>(METHODS.accountRead, { refreshToken: false });
          const limits = await s.conn
            .request<{ rateLimits: RateLimitSnapshot }>(METHODS.rateLimitsRead, {})
            .then((r) => r.rateLimits)
            .catch(() => null);
          const models = await s.conn
            .request<ModelListResult>(METHODS.modelList, { includeHidden: false })
            .then((r) => r.data.filter((m) => !m.hidden).map((m) => m.model))
            .catch(() => []);
          const signedIn = Boolean(a.account) || !a.requiresOpenaiAuth;
          const plan =
            a.account && 'planType' in a.account && typeof a.account.planType === 'string'
              ? a.account.planType
              : null;
          return {
            signedIn,
            source:
              s.auth === 'key' ? 'API key in the Keychain' : signedIn ? `${CODEX_NAME}’s own sign-in` : null,
            plan,
            models,
            windows: accountWindows(limits),
          };
        });
      } catch {
        value = null;
      }
      account = { at: Date.now(), value };
      return value;
    },
    startSession(opts) {
      return new CodexSession(opts, options, hooks);
    },
  };
}

interface SessionHooks {
  learn(size?: number): void;
  started(s: Server): void;
}

interface TurnState {
  /** Codex's id, once `turn/start` answered or `turn/started` came. */
  id: string | null;
  started: number;
  done: Promise<Turn>;
  finish(turn: Turn): void;
  abort: AbortController;
  /** Codex's running total when the turn began. */
  before: TokenUsage;
  /** The last error Codex reported that it won't retry. */
  error: TurnError | null;
  /** Stop was asked for before Codex named the turn. */
  stopAsked: boolean;
}

const sum = (a: TokenUsage, b: TokenUsage): TokenUsage => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
});

class CodexSession implements AgentSession {
  readonly events = new AsyncQueue<AgentEvent>();
  readonly sessionId: Promise<string>;
  #resolveId!: (id: string) => void;
  #rejectId!: (e: unknown) => void;
  #server: Server | null = null;
  #host: SessionHostTools | null = null;
  /** Your MCP servers, served through Strukt so their calls pass the requirement. */
  readonly #proxied: { server: ProxiedServer; endpoint: HostEndpoint }[] = [];
  #threadId: string | null = null;
  #model: string;
  #effort: Effort | undefined;
  #window = UNKNOWN_CONTEXT;
  #contextUsed = 0;
  /** Codex's running token total, as last reported. */
  #codexTotal: TokenUsage = NO_TOKENS;
  /** The session's running totals, to resume from (`usageBaseline`). */
  #totals: TokenUsage = NO_TOKENS;
  #limits: RateLimitSnapshot | null = null;
  /** File changes Codex announced, by item id, until they finish. */
  readonly #changes = new Map<string, FileUpdateChange[]>();
  #turn: TurnState | null = null;
  #turnDone: Promise<void> | null = null;
  #queue: UserMessage[] = [];
  #compacting: { resolve: () => void } | null = null;
  /** Turns Codex runs to compact: their events never belong to one of yours, even when they come late. */
  readonly #compactionTurns = new Set<string>();
  #closed = false;
  readonly #sessionAbort = new AbortController();
  readonly #ready: Promise<boolean>;

  constructor(
    private readonly opts: SessionOptions,
    private readonly provider: CodexProviderOptions,
    private readonly hooks: SessionHooks,
  ) {
    this.#model = opts.model;
    this.#effort = opts.effort;
    this.sessionId = new Promise((resolve, reject) => {
      this.#resolveId = resolve;
      this.#rejectId = reject;
    });
    this.sessionId.catch(() => undefined);
    if (opts.usageBaseline) {
      const base = Object.values(opts.usageBaseline.usage).reduce(sum, NO_TOKENS);
      this.#totals = base;
      this.#codexTotal = base;
    }
    this.#ready = this.#start().then(
      () => true,
      (error: unknown) => {
        this.#fail(error);
        return false;
      },
    );
  }

  #fail(error: unknown) {
    if (this.#closed) return;
    const tail = this.#server?.proc.stderr().at(-1);
    if (error instanceof CodexStartError)
      this.events.push({ type: 'error', code: error.code, message: error.message });
    else
      this.events.push({
        type: 'error',
        message: `${CODEX_NAME}: ${textOf(error)}${tail ? ` (${tail.slice(0, 300)})` : ''}`,
      });
    this.#rejectId(error);
    void this.close();
  }

  /** The sandbox Codex keeps for itself: none under Strukt's (Seatbelt can't nest), else its own. */
  #sandboxPolicy(): SandboxPolicy {
    if (this.opts.sandbox) return { type: 'externalSandbox', networkAccess: 'enabled' };
    if (this.opts.readOnly || this.opts.hostTools?.only) return { type: 'readOnly', networkAccess: false };
    return { type: 'workspaceWrite', writableRoots: [this.opts.cwd], networkAccess: true };
  }

  #approvals(): ApprovalContext {
    return {
      ...(this.opts.toolPermit ? { permit: this.opts.toolPermit } : {}),
      readOnly: this.opts.readOnly === true,
      signal: this.#turn?.abort.signal ?? this.#sessionAbort.signal,
      changes: (id) => this.#changes.get(id),
    };
  }

  async #start(): Promise<void> {
    const opts = this.opts;
    this.#host = await serveSessionHostTools(opts, {
      ...(this.provider.shim ? { shim: this.provider.shim } : {}),
      ...(this.provider.endpointRoot ? { root: this.provider.endpointRoot } : {}),
    });
    if (this.#closed) return;
    const env = {
      ...cleanEnv(this.provider.baseEnv ?? process.env),
      ...opts.env,
      ...opts.sandbox?.env,
    };
    const server = await openServer(this.provider, {
      cwd: opts.cwd,
      env,
      requireSignIn: true,
      ...(opts.sandbox ? { profile: opts.sandbox.profile } : {}),
    });
    if (this.#closed) {
      server.conn.close();
      server.proc.stop();
      return;
    }
    this.#server = server;
    this.hooks.started(server);
    const { conn } = server;
    void server.exited.then((why) => this.#exited(why));
    conn.onNotification((method, params) => this.#onNotification(method, params));
    conn.onRequest(SERVER_REQUESTS.commandApproval, (p) =>
      decideCommand(p as CommandApprovalParams, this.#approvals()),
    );
    conn.onRequest(SERVER_REQUESTS.fileChangeApproval, (p) =>
      decideFileChange(p as FileChangeApprovalParams, this.#approvals()),
    );
    conn.onRequest(SERVER_REQUESTS.permissionsApproval, (p) =>
      decidePermissions(p as PermissionsApprovalParams, this.#approvals()),
    );
    conn.onRequest(SERVER_REQUESTS.userInput, (p) =>
      answerQuestions(p as UserInputParams, this.#approvals()),
    );
    conn.onRequest(SERVER_REQUESTS.elicitation, (p) =>
      answerElicitation(p as ElicitationParams, this.#approvals()),
    );

    // D25.7: skills installed elsewhere as extra roots, for this process only.
    const roots = [...new Set((opts.skills ?? []).map((s) => s.path))];
    if (roots.length) await conn.request(METHODS.skillsExtraRoots, { extraRoots: roots });

    // MCP servers and Strukt's tools in the thread's config, over stdin (D25.7).
    const servers = await this.#mcpServers(env);
    if (this.#host) {
      const s = this.#host.handover.stdio;
      servers[this.#host.server] = { command: s.command, args: [...s.args], env: { ...s.env } };
    }
    const config: Record<string, unknown> = { mcp_servers: servers };
    // Someone else's checkout: its instruction files stay unread.
    if (opts.untrustedFolder) config.project_doc_max_bytes = 0;
    const params: ThreadParams = {
      model: this.#model === CODEX_DEFAULT_MODEL ? null : this.#model,
      cwd: opts.cwd,
      approvalPolicy: 'untrusted',
      config,
      developerInstructions: opts.instructions ?? null,
    };
    const result =
      opts.resume && opts.fork
        ? await conn.request<ThreadResult>(METHODS.threadFork, { ...params, threadId: opts.resume })
        : opts.resume
          ? await conn.request<ThreadResult>(METHODS.threadResume, { ...params, threadId: opts.resume })
          : await conn.request<ThreadResult>(METHODS.threadStart, params);
    const id = result.thread.id;
    this.#threadId = id;
    // Codex's default is named once Codex picks it.
    if (this.#model === CODEX_DEFAULT_MODEL && result.model) this.#model = result.model;
    this.#resolveId(id);
    this.events.push({ type: 'session', sessionId: id, model: this.#model });
  }

  /**
   * Your MCP servers for Codex's config. With a tool requirement (every session in the app), each
   * goes through Strukt: Strukt connects to it and serves its tools on an endpoint under the same
   * name, so Codex's calls to it pass the guard and its approval cards like Claude's do (D25.5). Codex
   * on its own would call them with no request to Strukt. A server that doesn't start is left out,
   * with a notice in the chat.
   */
  async #mcpServers(env: Readonly<Record<string, string | undefined>>) {
    const opts = this.opts;
    if (!opts.toolPermit) return mcpServersFor(opts.mcpServers, this.provider.secrets);
    const out: Record<string, Record<string, unknown>> = {};
    const proxy = this.provider.proxy ?? proxyMcpServer;
    for (const [name, spec] of Object.entries(opts.mcpServers ?? {})) {
      if (this.#closed) break;
      let server: ProxiedServer;
      try {
        server = await proxy(name, spec, {
          secrets: this.provider.secrets,
          cwd: opts.cwd,
          env,
          ...(opts.sandbox ? { profile: opts.sandbox.profile } : {}),
        });
      } catch (error) {
        this.events.push({ type: 'notice', message: `${textOf(error)} Codex goes on without it.` });
        continue;
      }
      const endpoint = await serveHostTools({
        tools: server.set,
        requirement: opts.toolPermit,
        ...(this.provider.endpointRoot ? { root: this.provider.endpointRoot } : {}),
      });
      this.#proxied.push({ server, endpoint });
      const s = hostEndpointHandover(endpoint, this.provider.shim).stdio;
      out[name] = { command: s.command, args: [...s.args], env: { ...s.env } };
    }
    return out;
  }

  #exited(why: string) {
    if (this.#closed) return;
    this.events.push({ type: 'error', message: why });
    if (this.#turn) this.#endTurn('error', ['The agent stopped.']);
    void this.close();
  }

  #onNotification(method: string, raw: unknown) {
    if (this.#closed) return;
    const params = (raw ?? {}) as Record<string, unknown>;
    if (typeof params.threadId === 'string' && this.#threadId && params.threadId !== this.#threadId) return;
    const turn = this.#turn;
    switch (method) {
      case NOTIFICATIONS.tokenUsage: {
        const u = (params as unknown as TokenUsageNotification).tokenUsage;
        this.#codexTotal = tokensOf(u.total);
        this.#contextUsed = u.last.totalTokens;
        if (u.modelContextWindow) {
          this.#window = u.modelContextWindow;
          this.hooks.learn(u.modelContextWindow);
        }
        return;
      }
      case NOTIFICATIONS.rateLimits: {
        const s = (params as { rateLimits: RateLimitSnapshot }).rateLimits;
        // A rolling update is sparse: keep what it leaves out.
        this.#limits = {
          ...this.#limits,
          ...Object.fromEntries(Object.entries(s).filter(([, v]) => v != null)),
        };
        for (const e of rateLimitEvents(this.#limits)) this.events.push(e);
        return;
      }
      case NOTIFICATIONS.compacted:
        if (typeof params.turnId === 'string') this.#compactionTurns.add(params.turnId);
        this.#compacting?.resolve();
        return;
      case NOTIFICATIONS.turnCompleted: {
        const t = (params as { turn: Turn }).turn;
        if (this.#compactionTurns.delete(t.id)) return this.#compacting?.resolve();
        if (this.#compacting && !turn) return this.#compacting.resolve();
        if (turn && (!turn.id || turn.id === t.id)) turn.finish(t);
        return;
      }
      case NOTIFICATIONS.turnStarted: {
        const t = (params as { turn: Turn }).turn;
        if (this.#compacting && !turn) {
          this.#compactionTurns.add(t.id);
          return;
        }
        if (this.#compactionTurns.has(t.id)) return;
        if (turn && !turn.id) turn.id = t.id;
        return;
      }
      case NOTIFICATIONS.error: {
        const p = params as { error: TurnError; willRetry: boolean };
        if (turn && !p.willRetry) turn.error = p.error;
        return;
      }
    }
    if (!turn) return;
    switch (method) {
      case NOTIFICATIONS.agentMessageDelta: {
        const delta = (params as { delta: string }).delta;
        if (delta) this.events.push({ type: 'delta', text: delta });
        return;
      }
      case NOTIFICATIONS.itemStarted:
        return this.#itemStarted((params as { item: ThreadItem }).item);
      case NOTIFICATIONS.itemCompleted:
        return this.#itemCompleted((params as { item: ThreadItem }).item);
    }
  }

  #itemStarted(item: ThreadItem) {
    if (item.type === 'fileChange')
      this.#changes.set(item.id, (item as Extract<ThreadItem, { type: 'fileChange' }>).changes);
    const tool = toolOf(item);
    if (tool)
      this.events.push({
        type: 'tool_use',
        id: item.id,
        name: tool.name,
        input: tool.input,
        ...(tool.diff ? { diff: tool.diff } : {}),
      });
  }

  #itemCompleted(item: ThreadItem) {
    switch (item.type) {
      case 'agentMessage': {
        const text = (item as Extract<ThreadItem, { type: 'agentMessage' }>).text;
        if (text) this.events.push({ type: 'text', text });
        return;
      }
      case 'reasoning': {
        const r = item as Extract<ThreadItem, { type: 'reasoning' }>;
        const text = (r.summary.length ? r.summary : r.content).join('\n\n').trim();
        if (text) this.events.push({ type: 'reasoning', text });
        return;
      }
      case 'contextCompaction':
        this.events.push({ type: 'compact', trigger: 'auto', before: this.#contextUsed });
        return;
    }
    if (item.type === 'fileChange') this.#changes.delete(item.id);
    const result = resultOf(item);
    if (result) this.events.push({ type: 'tool_result', toolUseId: item.id, ...result });
  }

  send(message: UserMessage): void {
    if (this.#closed) return;
    // Send now: into the running turn (`turn/steer`), when Codex has named it.
    if (message.now && this.#turn?.id && this.#server && this.#threadId) {
      const turnId = this.#turn.id;
      void this.#server.conn
        .request(METHODS.turnSteer, {
          threadId: this.#threadId,
          input: [{ type: 'text', text: message.text }],
          expectedTurnId: turnId,
        })
        .catch(() => {
          // The turn ended first: it goes in the next one.
          this.#queue.push({ ...message, now: false });
          if (!this.#turnDone) this.#turnDone = this.#drain();
        });
      return;
    }
    this.#queue.push(message);
    if (!this.#turnDone) this.#turnDone = this.#drain();
  }

  async #drain(): Promise<void> {
    try {
      if (!(await this.#ready)) return;
      while (this.#queue.length && !this.#closed) await this.#runTurn(this.#queue.shift()!);
    } finally {
      this.#turnDone = null;
    }
  }

  async #runTurn(message: UserMessage): Promise<void> {
    const { conn } = this.#server!;
    let finish!: (t: Turn) => void;
    const done = new Promise<Turn>((r) => (finish = r));
    const turn: TurnState = {
      id: null,
      started: Date.now(),
      done,
      finish,
      abort: new AbortController(),
      before: this.#codexTotal,
      error: null,
      stopAsked: false,
    };
    this.#turn = turn;
    try {
      const res = await conn.request<{ turn: Turn }>(METHODS.turnStart, {
        threadId: this.#threadId!,
        input: [{ type: 'text', text: message.text }],
        approvalPolicy: 'untrusted',
        sandboxPolicy: this.#sandboxPolicy(),
        ...(this.#model !== CODEX_DEFAULT_MODEL ? { model: this.#model } : {}),
        ...(effortFor(this.#effort) ? { effort: effortFor(this.#effort) } : {}),
      });
      turn.id ??= res.turn.id;
      if (turn.stopAsked) void this.#sendInterrupt(turn);
      const ended = await turn.done;
      this.#finishTurn(turn, ended);
    } catch (error) {
      if (this.#closed || this.#turn !== turn) return;
      this.events.push({ type: 'error', message: `${CODEX_NAME}: ${textOf(error)}` });
      this.#endTurn('error', [textOf(error)]);
    }
  }

  #finishTurn(turn: TurnState, ended: Turn) {
    if (this.#turn !== turn) return;
    const error = turn.error ?? ended.error ?? null;
    if (ended.status === 'failed' && error) this.events.push(errorEvent(error, CODEX_NAME, this.#limits));
    const reason =
      ended.status === 'completed' ? 'done' : ended.status === 'interrupted' ? 'interrupted' : 'error';
    this.#endTurn(reason, ended.status === 'failed' && error ? [error.message] : undefined);
  }

  #endTurn(reason: 'done' | 'interrupted' | 'error', errors?: string[]) {
    const turn = this.#turn;
    if (!turn) return;
    this.#turn = null;
    turn.abort.abort();
    // Whatever still waits on Codex's end of the turn stops waiting.
    turn.finish({ id: turn.id ?? '', status: 'interrupted' });
    const used = usageSince(this.#codexTotal, turn.before);
    this.#totals = sum(this.#totals, used);
    const counted = used.input + used.output + used.cacheRead + used.cacheWrite > 0;
    this.events.push({
      type: 'result',
      ok: reason === 'done',
      reason,
      usage: counted ? { [this.#model]: used } : {},
      durationMs: Date.now() - turn.started,
      totals: { usage: { [this.#model]: this.#totals }, costUsd: 0 },
      ...(errors?.length ? { errors } : {}),
    });
  }

  async #sendInterrupt(turn: TurnState): Promise<void> {
    if (!this.#server || !this.#threadId || !turn.id) return;
    await this.#server.conn
      .request(METHODS.turnInterrupt, { threadId: this.#threadId, turnId: turn.id })
      .catch(() => undefined);
  }

  async interrupt(): Promise<void> {
    // A turn that is queued but not yet started stops as soon as Codex names it.
    if (!this.#turn && this.#turnDone) {
      await Promise.race([this.#ready, new Promise((r) => setTimeout(r, 1000).unref())]);
      for (let i = 0; i < 50 && !this.#turn && this.#turnDone; i++)
        await new Promise((r) => setTimeout(r, 20));
    }
    const turn = this.#turn;
    if (!turn) return;
    // Cards waiting on this turn end: Codex hears `cancel`.
    turn.abort.abort();
    if (turn.id) void this.#sendInterrupt(turn);
    else turn.stopAsked = true;
    const timer = new Promise<'late'>((r) => setTimeout(() => r('late'), CANCEL_WAIT_MS).unref());
    if ((await Promise.race([turn.done.then(() => 'ok' as const), timer])) === 'late') {
      this.#endTurn('interrupted', [`${CODEX_NAME} didn’t confirm the stop.`]);
      await this.close();
    }
  }

  async setModel(model: string, effort?: Effort): Promise<void> {
    // Codex takes the model and effort with each turn: the next one uses them.
    this.#model = model;
    if (effort !== undefined) this.#effort = effort;
  }

  async contextUsage(): Promise<ContextUsage> {
    return { used: Math.min(this.#contextUsed, this.#window), window: this.#window };
  }

  async compact(): Promise<void> {
    if (!(await this.#ready) || !this.#server || !this.#threadId) return;
    if (this.#turn) throw new Error(`${CODEX_NAME} can compact only between turns.`);
    const before = this.#contextUsed;
    const done = new Promise<void>((resolve) => (this.#compacting = { resolve }));
    try {
      await this.#server.conn.request(METHODS.threadCompact, { threadId: this.#threadId });
      const timer = new Promise<void>((r) => setTimeout(r, COMPACT_WAIT_MS).unref());
      await Promise.race([done, timer]);
    } finally {
      this.#compacting = null;
    }
    this.events.push({
      type: 'compact',
      trigger: 'manual',
      before,
      ...(this.#contextUsed !== before ? { after: this.#contextUsed } : {}),
    });
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#sessionAbort.abort();
    if (this.#turn) this.#endTurn('interrupted');
    this.#compacting?.resolve();
    this.#server?.conn.close();
    this.#server?.proc.stop();
    await this.#host?.close().catch(() => undefined);
    for (const p of this.#proxied.splice(0)) {
      await p.endpoint.close().catch(() => undefined);
      await p.server.close().catch(() => undefined);
    }
    this.#rejectId(new Error('The session closed before it started.'));
    this.events.end();
  }
}
