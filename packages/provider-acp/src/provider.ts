/**
 * The generic ACP provider (D26.1): one `AgentProvider` for any agent that speaks the Agent Client
 * Protocol, on the protocol's official TypeScript SDK. Each session starts the agent's program,
 * `initialize`s, signs in when the profile says how, opens a session (`session/new`, or resumes
 * or loads an earlier one), sets its mode and model, and maps `session/prompt` turns and their
 * updates to Strukt's events. Strukt is the client: permissions go to the tool permit (D26.2), and
 * file and terminal calls run through Strukt (D26.3). MCP servers and Strukt's own tools go in
 * the session's `mcpServers` (D26.4), with secrets only in the protocol, never in arguments.
 */
import {
  AsyncQueue,
  type AgentEvent,
  type AgentProvider,
  type AgentSession,
  type ContextUsage,
  type Effort,
  type McpServerSpec,
  type ModelInfo,
  type SecretSource,
  type SessionOptions,
  type ToolCall,
  type UserMessage,
} from '@strukt/providers';
import {
  serveSessionHostTools,
  type SessionHostTools,
  type ShimCommand,
} from '@strukt/providers/host-endpoint';
import { StruktError } from '@strukt/shared';
import {
  client,
  PROTOCOL_VERSION,
  RequestError,
  type ClientConnection,
  type ContentBlock,
  type InitializeResponse,
  type McpServer,
  type NewSessionResponse,
  type SessionConfigOption,
  type SessionMode,
  type SessionNotification,
} from '@agentclientprotocol/sdk/unstable';
import { Terminals, readTextFile, writeTextFile, type ClientContext } from './client';
import { classifyMode, decidePermission, modeFor } from './permit';
import { flushThought, mapUpdate, newTurn, turnUsage, type TurnState } from './map';
import { cleanEnv, spawnAgent, type AgentProcess, type SpawnAgent } from './process';
import { acpCapabilities, type AcpAgentProfile } from './profile';

/** The SDK this provider speaks through, for Setup and health. */
export const ACP_SDK = '@agentclientprotocol/sdk';
export const ACP_SDK_VERSION = '2.0.2';

/** The model id that leaves the choice to the agent. */
export const AGENT_DEFAULT_MODEL = 'default';
/** Context assumed for a model until the agent reports its size. */
export const UNKNOWN_CONTEXT = 200_000;
/** How long Stop waits for the agent to end its turn before stopping it. */
export const CANCEL_WAIT_MS = 10_000;
/** The JSON-RPC error an agent answers with when it needs a sign-in. */
export const AUTH_REQUIRED = -32000;

export interface AcpProviderOptions {
  profile: AcpAgentProfile;
  /** The Keychain. Secrets for `profile.secretEnv` and MCP servers are read at session start. */
  secrets: SecretSource;
  /** The engine's environment; secrets in it are dropped. Default: the process's. */
  baseEnv?: Readonly<Record<string, string | undefined>>;
  /** Starts the agent's program. Tests pass a fake. */
  spawn?: SpawnAgent;
  /** How the agent starts Strukt's stdio shim (D23.3). */
  shim?: ShimCommand;
  /** Where host tool endpoints go (tests). */
  endpointRoot?: string;
  clientVersion?: string;
}

/** The models an agent offers in a session: a config option of the model category, or its list. */
export function modelsOf(response: { configOptions?: SessionConfigOption[] | null; models?: unknown }): {
  current: string | null;
  models: { id: string; label: string }[];
  configId: string | null;
} {
  const opt = response.configOptions?.find((o) => o.category === 'model' && o.type === 'select');
  if (opt && opt.type === 'select') {
    const flat = (opt.options as unknown[]).flatMap((o) =>
      o && typeof o === 'object' && 'options' in o
        ? ((o as { options: { value: string; name: string }[] }).options ?? [])
        : [o as { value: string; name: string }],
    );
    return {
      current: String(opt.currentValue),
      models: flat.map((o) => ({ id: o.value, label: o.name })),
      configId: opt.id,
    };
  }
  // Agents on older protocol drafts list models beside the session.
  const legacy = response.models as
    { currentModelId?: string; availableModels?: { modelId: string; name?: string }[] } | undefined;
  if (legacy?.availableModels?.length)
    return {
      current: legacy.currentModelId ?? null,
      models: legacy.availableModels.map((m) => ({ id: m.modelId, label: m.name ?? m.modelId })),
      configId: null,
    };
  return { current: null, models: [], configId: null };
}

/** Strukt's MCP servers as the agent's `mcpServers`, with their secrets read now. */
export async function mcpServersFor(
  specs: Readonly<Record<string, McpServerSpec>> | undefined,
  secrets: SecretSource,
  agent: Pick<NonNullable<InitializeResponse['agentCapabilities']>, 'mcpCapabilities'> | undefined,
): Promise<McpServer[]> {
  const out: McpServer[] = [];
  for (const [name, spec] of Object.entries(specs ?? {})) {
    if (spec.transport === 'stdio') {
      const env = { ...spec.env };
      for (const [k, secret] of Object.entries(spec.secretEnv)) {
        const value = await secrets.get(secret);
        if (value) env[k] = value;
      }
      out.push({
        name,
        command: spec.command,
        args: [...spec.args],
        env: Object.entries(env).map(([k, v]) => ({ name: k, value: v })),
      });
      continue;
    }
    // HTTP and SSE servers only when the agent says it takes them.
    if (!agent?.mcpCapabilities?.[spec.transport]) continue;
    const headers = { ...spec.headers };
    for (const [h, s] of Object.entries(spec.secretHeaders)) {
      const value = await secrets.get(s.secret);
      if (value) headers[h] = `${s.prefix ?? ''}${value}`;
    }
    out.push({
      type: spec.transport,
      name,
      url: spec.url,
      headers: Object.entries(headers).map(([k, v]) => ({ name: k, value: v })),
    });
  }
  return out;
}

const textOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** JSON-RPC errors agents use beyond the protocol's own: a rate limit, an unknown session. */
export const RATE_LIMITED = -32003;
export const RESOURCE_NOT_FOUND = -32002;
const INTERNAL_ERROR = -32603;

/** When a limit resets, from an error's data (`retryAfter` seconds or a `resetsAt` time). */
function resetOf(data: unknown): number | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const d = data as { retryAfter?: unknown; retryAfterSeconds?: unknown; resetsAt?: unknown };
  const after = typeof d.retryAfter === 'number' ? d.retryAfter : d.retryAfterSeconds;
  if (typeof after === 'number' && after > 0) return Date.now() + after * 1000;
  if (typeof d.resetsAt === 'number') return d.resetsAt < 1e12 ? d.resetsAt * 1000 : d.resetsAt;
  if (typeof d.resetsAt === 'string') {
    const at = Date.parse(d.resetsAt);
    return Number.isFinite(at) ? at : undefined;
  }
  return undefined;
}

/**
 * An agent error as an event: a usage limit (a pause card) for a rate limit, a sign-in error for
 * a missing sign-in, and a plain error with the agent's words for anything else.
 */
function errorEvent(
  error: unknown,
  name: string,
): Extract<AgentEvent, { type: 'error' }> | Extract<AgentEvent, { type: 'usage_limit' }> {
  const signIn = `${name} isn’t signed in. Sign in from Settings › Connections › Experimental integrations.`;
  if (!(error instanceof RequestError)) return { type: 'error', message: `${name}: ${textOf(error)}` };
  if (error.code === AUTH_REQUIRED) return { type: 'error', code: 'auth', message: signIn };
  // An agent that has no sign-in and can't open a browser where it runs.
  if (error.code === INTERNAL_ERROR && /no browser is available/i.test(error.message))
    return { type: 'error', code: 'auth', message: signIn };
  // Some agents put the model API's HTTP status in the code: 429 is a limit too.
  if (
    error.code === RATE_LIMITED ||
    error.code === 429 ||
    /rate.?limit|usage limit|quota exceeded|too many requests/i.test(error.message)
  ) {
    const resetsAt = resetOf(error.data);
    return {
      type: 'usage_limit',
      limit: 'rate limit',
      message: `${name} is rate limited. Strukt carries on after the wait.`,
      ...(resetsAt ? { resetsAt } : {}),
    };
  }
  if (error.code === RESOURCE_NOT_FOUND)
    return {
      type: 'error',
      message: `This conversation is gone from ${name}. It may have been deleted.`,
    };
  return { type: 'error', message: `${name}: ${textOf(error)}` };
}

export interface AcpProvider extends AgentProvider {
  readonly profile: AcpAgentProfile;
  /** What the agent said in `initialize` on its last start, once one ran. */
  lastInitialize(): InitializeResponse | null;
}

export function createAcpProvider(options: AcpProviderOptions): AcpProvider {
  const { profile } = options;
  const capabilities = acpCapabilities(profile);
  /** Models seen in the agent's sessions, after its own default. */
  const known = new Map<string, ModelInfo>();
  let window = UNKNOWN_CONTEXT;
  let initialized: InitializeResponse | null = null;

  const learn = (models: { id: string; label: string }[], size?: number) => {
    if (size) window = size;
    // An agent's own "default" is the first entry already.
    for (const m of models)
      if (m.id !== AGENT_DEFAULT_MODEL)
        known.set(m.id, { id: m.id, label: m.label, efforts: [], contextWindow: window });
  };

  return {
    id: profile.id,
    displayName: profile.displayName,
    capabilities,
    profile,
    lastInitialize: () => initialized,
    async models() {
      return [
        {
          id: AGENT_DEFAULT_MODEL,
          label: `${profile.displayName}’s default`,
          efforts: [],
          contextWindow: window,
          default: true,
        },
        ...[...known.values()].map((m) => ({ ...m, contextWindow: window })),
      ];
    },
    plan: () => ({ limited: true, label: `${profile.displayName}’s own account` }),
    startSession(opts) {
      return new AcpSession(opts, options, {
        learn,
        initialized: (r) => (initialized = r),
      });
    },
  };
}

interface SessionHooks {
  learn(models: { id: string; label: string }[], size?: number): void;
  initialized(r: InitializeResponse): void;
}

class AcpSession implements AgentSession {
  readonly events = new AsyncQueue<AgentEvent>();
  readonly sessionId: Promise<string>;
  #resolveId!: (id: string) => void;
  #rejectId!: (e: unknown) => void;
  #proc: AgentProcess | null = null;
  #conn: ClientConnection | null = null;
  #host: SessionHostTools | null = null;
  #terminals: Terminals | null = null;
  #id: string | null = null;
  #init: InitializeResponse | null = null;
  #modes: SessionMode[] = [];
  /** The mode Strukt put the session in, to set back when the agent leaves it for a worse one. */
  #modeId: string | null = null;
  #configOptions: SessionConfigOption[] = [];
  #legacyModels = false;
  #model: string;
  #commands: string[] = [];
  #context: { used: number; size: number } | null = null;
  #estimatedContext = 0;
  /** Updates are ignored while an earlier session's history replays (`session/load`). */
  #replaying = false;
  #turn: TurnState | null = null;
  #turnAbort: AbortController | null = null;
  #turnDone: Promise<void> | null = null;
  #queue: UserMessage[] = [];
  #firstTurn = true;
  #instructionsSent = false;
  #closed = false;
  readonly #allowed = new Set<string>();
  readonly #sessionAbort = new AbortController();
  readonly #ready: Promise<boolean>;

  constructor(
    private readonly opts: SessionOptions,
    private readonly provider: AcpProviderOptions,
    private readonly hooks: SessionHooks,
  ) {
    this.#model = opts.model;
    this.sessionId = new Promise((resolve, reject) => {
      this.#resolveId = resolve;
      this.#rejectId = reject;
    });
    this.sessionId.catch(() => undefined);
    this.#ready = this.#start().then(
      () => true,
      (error: unknown) => {
        this.#fail(error);
        return false;
      },
    );
  }

  get #name() {
    return this.provider.profile.displayName;
  }

  #fail(error: unknown) {
    if (this.#closed) return;
    const tail = this.#proc?.stderr().at(-1);
    const event = errorEvent(error, this.#name);
    this.events.push(
      tail && event.type === 'error' && !event.code
        ? { ...event, message: `${event.message} (${tail.slice(0, 300)})` }
        : event,
    );
    this.#rejectId(error);
    void this.close();
  }

  async #env(): Promise<Record<string, string>> {
    const { profile, secrets } = this.provider;
    const env: Record<string, string> = {
      ...cleanEnv(this.provider.baseEnv ?? process.env),
      ...profile.env,
      ...this.opts.env,
      ...this.opts.sandbox?.env,
    };
    for (const [name, secret] of Object.entries(profile.secretEnv ?? {})) {
      const value = await secrets.get(secret);
      if (value) env[name] = value;
    }
    return env;
  }

  async #start(): Promise<void> {
    const { profile } = this.provider;
    const opts = this.opts;
    this.#host = await serveSessionHostTools(opts, {
      ...(this.provider.shim ? { shim: this.provider.shim } : {}),
      ...(this.provider.endpointRoot ? { root: this.provider.endpointRoot } : {}),
    });
    if (this.#closed) return;
    const env = await this.#env();
    const commandEnv = {
      ...cleanEnv(this.provider.baseEnv ?? process.env),
      ...opts.env,
      ...opts.sandbox?.env,
    };
    const ctx: ClientContext = {
      cwd: opts.cwd,
      ...(opts.toolPermit ? { permit: opts.toolPermit } : {}),
      readOnly: opts.readOnly === true,
      env: commandEnv,
      ...(opts.sandbox ? { sandboxProfile: opts.sandbox.profile } : {}),
      allowed: this.#allowed,
      signal: this.#sessionAbort.signal,
    };
    this.#terminals = new Terminals(ctx);
    const terminals = this.#terminals;
    const proc = (this.provider.spawn ?? spawnAgent)({
      command: profile.command,
      args: profile.args,
      cwd: opts.cwd,
      env,
      ...(opts.sandbox ? { profile: opts.sandbox.profile } : {}),
    });
    this.#proc = proc;
    proc.child.once('exit', (code, signal) => this.#exited(code, signal));
    proc.child.once('error', (e) => this.#fail(e));

    const app = client({ name: 'strukt' })
      .onNotification('session/update', ({ params }) => this.#onUpdate(params))
      .onRequest('session/request_permission', ({ params, signal }) =>
        decidePermission(params.toolCall, params.options, {
          ...(opts.toolPermit ? { permit: opts.toolPermit } : {}),
          readOnly: opts.readOnly === true,
          signal: AbortSignal.any([signal, this.#turnAbort?.signal ?? this.#sessionAbort.signal]),
          onAllowed: (call: ToolCall) => {
            if (call.tool === 'Bash' && typeof call.input.command === 'string')
              this.#allowed.add(call.input.command);
          },
        }),
      )
      .onRequest('fs/read_text_file', ({ params }) => readTextFile(ctx, params))
      .onRequest('fs/write_text_file', ({ params }) => writeTextFile(ctx, params))
      .onRequest('terminal/create', ({ params }) => terminals.create(params))
      .onRequest('terminal/output', ({ params }) => terminals.output(params.terminalId))
      .onRequest('terminal/wait_for_exit', ({ params }) => terminals.waitForExit(params.terminalId))
      .onRequest('terminal/kill', ({ params }) => terminals.kill(params.terminalId))
      .onRequest('terminal/release', ({ params }) => terminals.release(params.terminalId));
    this.#conn = app.connect(proc.stream);
    const agent = this.#conn.agent;

    const init = await agent.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true },
      clientInfo: { name: 'strukt', title: 'Strukt', version: this.provider.clientVersion ?? '0.0.0' },
    });
    if (init.protocolVersion !== PROTOCOL_VERSION)
      throw new StruktError(
        'UNAVAILABLE',
        `${this.#name} speaks version ${init.protocolVersion} of the protocol. Strukt speaks ${PROTOCOL_VERSION}.`,
        { details: { agentError: 'cli_version' } },
      );
    this.#init = init;
    this.hooks.initialized(init);
    // D26.5: the sign-in method the profile names, when the agent lists it.
    const method = profile.authMethod;
    if (method && init.authMethods?.some((m) => m.id === method))
      await agent.request('authenticate', { methodId: method });

    const caps = init.agentCapabilities ?? {};
    const mcpServers = await mcpServersFor(opts.mcpServers, this.provider.secrets, caps);
    if (this.#host) {
      const s = this.#host.handover.stdio;
      mcpServers.push({
        name: this.#host.server,
        command: s.command,
        args: [...s.args],
        env: Object.entries(s.env).map(([name, value]) => ({ name, value })),
      });
    }
    const systemPrompt =
      opts.instructions && caps.sessionCapabilities?.systemPrompt
        ? { systemPrompt: { mode: 'append', content: [{ type: 'text' as const, text: opts.instructions }] } }
        : {};
    if (systemPrompt.systemPrompt) this.#instructionsSent = true;

    let response: Partial<NewSessionResponse> & { sessionId?: string };
    const resume = opts.resume;
    if (resume && opts.fork && caps.sessionCapabilities?.fork) {
      response = await agent.request('session/fork', {
        sessionId: resume,
        cwd: opts.cwd,
        mcpServers,
        ...systemPrompt,
      });
    } else if (resume && !opts.fork && caps.sessionCapabilities?.resume) {
      response = {
        ...(await agent.request('session/resume', { sessionId: resume, cwd: opts.cwd, mcpServers })),
        sessionId: resume,
      };
      this.#firstTurn = false;
    } else if (resume && !opts.fork && caps.loadSession) {
      this.#replaying = true;
      try {
        response = {
          ...((await agent.request('session/load', { sessionId: resume, cwd: opts.cwd, mcpServers })) ?? {}),
          sessionId: resume,
        };
      } finally {
        this.#replaying = false;
      }
      this.#firstTurn = false;
    } else {
      response = await agent.request('session/new', { cwd: opts.cwd, mcpServers, ...systemPrompt });
    }
    const id = response.sessionId!;
    this.#id = id;
    this.#modes = response.modes?.availableModes ?? [];
    this.#configOptions = response.configOptions ?? [];
    const found = modelsOf(response);
    this.#legacyModels = found.models.length > 0 && !found.configId;
    this.hooks.learn(found.models);

    // D26.2: read-only sessions in the agent's read-only mode, the rest in a mode that asks.
    const want = opts.readOnly ? 'read-only' : 'ask';
    const mode = modeFor(this.#modes, want);
    const current = response.modes?.currentModeId;
    if (mode && mode.id !== current)
      await agent.request('session/set_mode', { sessionId: id, modeId: mode.id });
    else if (!mode && current && this.#modes.length)
      throw new StruktError('UNAVAILABLE', `${this.#name} has no mode that asks before tools.`);
    this.#modeId = mode?.id ?? current ?? null;

    if (this.#model !== AGENT_DEFAULT_MODEL && found.models.some((m) => m.id === this.#model)) {
      if (found.current !== this.#model) await this.#setModel(this.#model);
    } else this.#model = found.current ?? AGENT_DEFAULT_MODEL;
    await this.#setEffort(opts.effort);

    this.#resolveId(id);
    this.events.push({
      type: 'session',
      sessionId: id,
      model: this.#model,
      ...(this.#commands.length ? { commands: [...this.#commands] } : {}),
    });
  }

  #exited(code: number | null, signal: NodeJS.Signals | null) {
    if (this.#closed) return;
    const tail = this.#proc?.stderr().at(-1);
    this.events.push({
      type: 'error',
      message: `${this.#name} stopped (${signal ?? `exit ${code}`})${tail ? `: ${tail.slice(0, 300)}` : ''}.`,
    });
    if (this.#turn) this.#endTurn('error', 0, ['The agent stopped.']);
    void this.close();
  }

  #onUpdate(n: SessionNotification) {
    if (this.#replaying || this.#closed || (this.#id && n.sessionId !== this.#id)) return;
    const u = n.update;
    switch (u.sessionUpdate) {
      case 'available_commands_update':
        this.#commands = u.availableCommands.map((c) => c.name);
        return;
      case 'config_option_update':
        this.#configOptions = u.configOptions;
        return;
      case 'usage_update':
        this.#context = { used: u.used, size: u.size };
        this.hooks.learn([], u.size);
        return;
      case 'current_mode_update':
        void this.#modeChanged(u.currentModeId);
        return;
      default:
        if (!this.#turn) return;
        for (const e of mapUpdate(u, this.#turn, (id) => this.#terminals?.text(id))) this.events.push(e);
    }
  }

  /**
   * The agent changed its own mode mid-session (bug 13). A mode that skips every check, or one
   * that leaves a read-only session's mode, is set back with a notice. When setting it back
   * fails, the notice says so and the session goes on: commands still run through the sandbox.
   */
  async #modeChanged(modeId: string) {
    const kept = this.#modeId;
    if (!kept || modeId === kept || this.#closed) return;
    const to = this.#modes.find((m) => m.id === modeId);
    const back = this.#modes.find((m) => m.id === kept);
    const toClass = to ? classifyMode(to) : 'ask';
    const leavesReadOnly = this.opts.readOnly && toClass !== 'read-only';
    if (toClass !== 'unrestricted' && !leavesReadOnly) {
      this.#modeId = modeId;
      return;
    }
    const what = `${this.#name} switched itself to ${to?.name ?? modeId}`;
    try {
      await this.#conn!.agent.request('session/set_mode', { sessionId: this.#id!, modeId: kept });
      this.events.push({
        type: 'notice',
        message: `${what}, which doesn't ask before tools. Strukt set it back to ${back?.name ?? kept}.`,
      });
    } catch (e) {
      this.events.push({
        type: 'notice',
        message: `${what}, which doesn't ask before tools, and didn't take ${back?.name ?? kept} back (${textOf(e)}). Its commands still run inside the sandbox.`,
      });
    }
  }

  send(message: UserMessage): void {
    if (this.#closed) return;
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
    const agent = this.#conn!.agent;
    const turn = newTurn();
    this.#turn = turn;
    this.#turnAbort = new AbortController();
    const started = Date.now();
    const blocks: ContentBlock[] = [];
    if (this.#firstTurn && this.opts.instructions && !this.#instructionsSent) {
      blocks.push({ type: 'text', text: `<instructions>\n${this.opts.instructions}\n</instructions>` });
      this.#instructionsSent = true;
    }
    this.#firstTurn = false;
    blocks.push({ type: 'text', text: message.text });
    const promptText = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    try {
      const res = await agent.request('session/prompt', { sessionId: this.#id!, prompt: blocks });
      for (const e of flushThought(turn)) this.events.push(e);
      const { usage } = turnUsage(res.usage, promptText, turn.text);
      this.#estimatedContext += usage.input + usage.output;
      if (turn.text) this.events.push({ type: 'text', text: turn.text });
      const reason =
        res.stopReason === 'end_turn'
          ? 'done'
          : res.stopReason === 'cancelled'
            ? 'interrupted'
            : res.stopReason === 'max_turn_requests'
              ? 'max_turns'
              : 'error';
      const errors =
        res.stopReason === 'max_tokens'
          ? ['The reply hit the model’s length limit.']
          : res.stopReason === 'refusal'
            ? [`${this.#name} declined to go on.`]
            : undefined;
      this.#endTurn(reason, Date.now() - started, errors, usage);
    } catch (error) {
      if (this.#closed) return;
      this.events.push(errorEvent(error, this.#name));
      this.#endTurn('error', Date.now() - started, [textOf(error)]);
    }
  }

  #endTurn(
    reason: 'done' | 'interrupted' | 'max_turns' | 'error',
    durationMs: number,
    errors?: string[],
    usage?: { input: number; output: number; cacheRead: number; cacheWrite: number },
  ) {
    if (!this.#turn) return;
    this.#turn = null;
    this.#turnAbort = null;
    this.#allowed.clear();
    this.events.push({
      type: 'result',
      ok: reason === 'done',
      reason,
      usage: usage ? { [this.#model]: usage } : {},
      durationMs,
      ...(errors?.length ? { errors } : {}),
    });
  }

  async interrupt(): Promise<void> {
    if (!this.#turn || !this.#conn || !this.#id) return;
    // Cards waiting on this turn end: the protocol answers them as cancelled.
    this.#turnAbort?.abort();
    await this.#conn.agent.notify('session/cancel', { sessionId: this.#id }).catch(() => undefined);
    const done = this.#turnDone;
    if (!done) return;
    const timer = new Promise<'late'>((r) => setTimeout(() => r('late'), CANCEL_WAIT_MS).unref());
    if ((await Promise.race([done.then(() => 'ok' as const), timer])) === 'late') {
      this.#endTurn('interrupted', 0, [`${this.#name} didn’t confirm the stop.`]);
      await this.close();
    }
  }

  async #setModel(model: string): Promise<void> {
    const agent = this.#conn!.agent;
    const option = this.#configOptions.find((o) => o.category === 'model');
    if (option) {
      const res = await agent.request('session/set_config_option', {
        sessionId: this.#id!,
        configId: option.id,
        value: model,
      });
      this.#configOptions = res.configOptions;
    } else if (this.#legacyModels) {
      await agent.request('session/set_model', { sessionId: this.#id!, modelId: model });
    } else throw new StruktError('INVALID_INPUT', `${this.#name} doesn’t let Strukt pick its model.`);
    this.#model = model;
  }

  /** Effort through the agent's thought-level option, when it lists that level. */
  async #setEffort(effort: Effort | undefined): Promise<void> {
    const option = this.#configOptions.find((o) => o.category === 'thought_level' && o.type === 'select');
    if (!effort || !option || option.type !== 'select' || option.currentValue === effort) return;
    const values = (option.options as unknown[]).flatMap((o) =>
      o && typeof o === 'object' && 'options' in o
        ? (o as { options: { value: string }[] }).options.map((x) => x.value)
        : [(o as { value: string }).value],
    );
    if (!values.includes(effort)) return;
    const res = await this.#conn!.agent.request('session/set_config_option', {
      sessionId: this.#id!,
      configId: option.id,
      value: effort,
    });
    this.#configOptions = res.configOptions;
  }

  async setModel(model: string, effort?: Effort): Promise<void> {
    if (!(await this.#ready)) throw new StruktError('UNAVAILABLE', `${this.#name} isn’t running.`);
    if (model !== this.#model && model !== AGENT_DEFAULT_MODEL) await this.#setModel(model);
    await this.#setEffort(effort);
  }

  async contextUsage(): Promise<ContextUsage> {
    if (this.#context) return { used: this.#context.used, window: this.#context.size };
    return { used: Math.min(this.#estimatedContext, UNKNOWN_CONTEXT), window: UNKNOWN_CONTEXT };
  }

  async compact(): Promise<void> {
    throw new StruktError('INVALID_INPUT', `${this.#name} can’t compact its context from Strukt.`);
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#sessionAbort.abort();
    this.#turnAbort?.abort();
    if (this.#turn) this.#endTurn('interrupted', 0);
    const caps = this.#init?.agentCapabilities;
    if (this.#conn && this.#id && caps?.sessionCapabilities?.close) {
      await Promise.race([
        this.#conn.agent.request('session/close', { sessionId: this.#id }).catch(() => undefined),
        new Promise((r) => setTimeout(r, 1000).unref()),
      ]);
    }
    this.#terminals?.closeAll();
    this.#conn?.close();
    this.#proc?.stop();
    await this.#host?.close().catch(() => undefined);
    this.#rejectId(new StruktError('UNAVAILABLE', 'The session closed before it started.'));
    this.events.end();
  }
}
