import type {
  AgentAccount,
  AgentCapabilities,
  AgentEvent,
  AgentProvider,
  AgentSession,
  ContextUsage,
  Effort,
  ModelInfo,
  SessionOptions,
  TokenUsage,
  UsagePlan,
  UserMessage,
} from './agent';
import { AsyncQueue } from './async-queue';
import type { SmallModelProvider, SmallModelRequest, SmallModelResult } from './small-model';

/**
 * A scripted AI agent for tests and for running the app without spending tokens. It keeps
 * sessions in memory the way a real provider keeps them on disk, so resume and fork work.
 */

export interface FakeHistoryEntry {
  role: 'user' | 'assistant';
  text: string;
}

/** What the fake remembers about a session, for tests to inspect. */
export interface FakeSessionRecord {
  id: string;
  options: SessionOptions;
  model: string;
  effort: Effort | undefined;
  history: FakeHistoryEntry[];
  /** Messages sent to this session, in order. */
  received: UserMessage[];
  /** Messages that joined a running turn (Send now). */
  folded: UserMessage[];
  /** Whether it was forked from another session. */
  forkedFrom?: string;
  readOnly: boolean;
  turns: number;
  compactions: number;
  closed: boolean;
}

export interface FakeTurn {
  /** The message that started the turn. */
  message: UserMessage;
  session: FakeSessionRecord;
  /** Aborted when the turn is interrupted or the session closes. */
  signal: AbortSignal;
  /** Messages folded into this turn so far. */
  folded: readonly UserMessage[];
}

/** Produces a turn's events. `result` is added by the fake; don't emit it. */
export type FakeScript = (turn: FakeTurn) => AsyncIterable<AgentEvent> | Iterable<AgentEvent>;

export interface FakeProviderOptions {
  id?: string;
  displayName?: string;
  script?: FakeScript;
  models?: ModelInfo[];
  capabilities?: Partial<AgentCapabilities>;
  /** Tokens a fresh session already holds (instructions, tools). Default 2000. */
  baseContext?: number;
  /** Delay between streamed chunks in ms. Default 0. */
  chunkDelayMs?: number;
  /** The account's plan (D16.5). Left out, the fake has none, like a provider that can't tell. */
  plan?: UsagePlan;
  /** What `account()` answers. Left out, the fake has no account probe. */
  account?: AgentAccount | null;
  /** Its own slash commands, reported when a session starts. */
  commands?: string[];
  /** Multiplies the tokens each turn reports, so a demo shows usage like real work. Default 1. */
  usageScale?: number;
  /** Take over opens `fake-agent --resume <id>`; false leaves Take over out. */
  takeOver?: boolean;
}

export const FAKE_MODELS: ModelInfo[] = [
  {
    id: 'fake-large',
    label: 'Fake large',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
    contextWindow: 200_000,
    price: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 },
    default: true,
  },
  {
    id: 'fake-small',
    label: 'Fake small',
    efforts: [],
    contextWindow: 100_000,
    price: { input: 0.1, output: 0.2, cacheRead: 0.01, cacheWrite: 0.125 },
  },
];

/** Roughly four characters per token, like English prose. */
export const tokensOf = (text: string) => Math.ceil(text.length / 4);

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/**
 * The default script. It reads a file, answers with a short echo and, for a few words in the
 * message, does more:
 * - `[slow]` keeps the turn running until it is interrupted (or 30 s pass);
 * - `edit <path>` reports an Edit tool call on that file;
 * - `ask` asks a question with two options (`ask twice`: two questions);
 * - `run: <command>` runs a Bash call through the session's tool requirement, like a real provider's
 *   hook: refused, asked about (an approval card) or run;
 * - `[limit]` stops on a usage limit that resets in an hour (`[rate limit]`: one with no reset);
 * - `tool: <name> {json}` calls one of the session's host tools (Home's) with those arguments.
 *   A session with only host tools reads no file.
 */
export const defaultFakeScript: FakeScript = async function* ({ message, session, signal, folded }) {
  if (/\[(rate )?limit\]/.test(message.text)) {
    const rate = message.text.includes('[rate limit]');
    yield {
      type: 'usage_limit',
      limit: rate ? 'rate limit' : '5-hour limit',
      message: rate ? 'Too many requests.' : 'The 5-hour limit is used up.',
      ...(rate ? {} : { resetsAt: Date.now() + 60 * 60_000 }),
    };
    return;
  }
  const hosted = session.options.hostTools;
  if (!hosted?.only) {
    yield { type: 'tool_use', id: `tu-${session.turns}-1`, name: 'Read', input: { file_path: 'README.md' } };
    yield { type: 'tool_result', toolUseId: `tu-${session.turns}-1`, ok: true, output: '# README' };
  }
  let n = 0;
  for (const m of message.text.matchAll(/^tool:\s*([\w-]+)\s*(\{.*\})?\s*$/gm)) {
    const id = `tu-${session.turns}-h${++n}`;
    const name = m[1]!;
    let args: Record<string, unknown> = {};
    try {
      args = m[2] ? (JSON.parse(m[2]) as Record<string, unknown>) : {};
    } catch {
      // Bad JSON reaches the tool as no arguments; it says what is missing.
    }
    yield { type: 'tool_use', id, name: `mcp__${hosted?.server ?? 'host'}__${name}`, input: args };
    const t = hosted?.tools.find((x) => x.name === name);
    const out = t ? await t.run(args).catch((e: unknown) => ({ text: String(e), isError: true })) : null;
    yield {
      type: 'tool_result',
      toolUseId: id,
      ok: Boolean(out && !out.isError),
      output: out?.text ?? `No tool named ${name}.`,
    };
  }
  const edit = /\bedit\s+(\S+)/i.exec(message.text);
  if (edit) {
    yield {
      type: 'tool_use',
      id: `tu-${session.turns}-2`,
      name: 'Edit',
      input: { file_path: edit[1], old_string: 'a', new_string: 'b' },
    };
    yield { type: 'tool_result', toolUseId: `tu-${session.turns}-2`, ok: true, output: 'Edited.' };
  }
  const run = /\brun:\s*(.+)$/im.exec(message.text);
  if (run) {
    const id = `tu-${session.turns}-3`;
    const call = { tool: 'Bash', input: { command: run[1]!.trim() }, id };
    yield { type: 'tool_use', id, name: 'Bash', input: call.input };
    const requirement = session.options.toolPermit;
    const verdict = requirement ? requirement.check(call) : ({ decision: 'allow' } as const);
    let ok = verdict.decision === 'allow';
    let output = ok ? 'ran' : verdict.decision === 'deny' ? verdict.reason : '';
    if (verdict.decision === 'ask' && requirement) {
      const answer = await requirement.approve(call, verdict.reason, signal);
      ok = answer.allow;
      output = ok ? 'ran' : (answer.message ?? 'Not allowed.');
    }
    yield { type: 'tool_result', toolUseId: id, ok, output };
  }
  if (message.text.includes('[slow]')) await sleep(30_000, signal);
  if (signal.aborted) return;
  if (/\bask\b/i.test(message.text)) {
    yield {
      type: 'ask',
      id: `ask-${session.turns}`,
      question: 'Which way should I go?',
      options: [{ label: 'The first way', description: 'Recommended.' }, { label: 'The second way' }],
    };
    if (/\bask twice\b/i.test(message.text))
      yield {
        type: 'ask',
        id: `ask-${session.turns}-2`,
        question: 'Keep the old name?',
        options: [{ label: 'Keep it', description: 'Recommended. Fewer changes.' }, { label: 'Rename it' }],
      };
  }
  const extra = folded.length ? ` Also: ${folded.map((m) => m.text).join(' / ')}.` : '';
  // Home's snapshot prefix is context, not what you said.
  const said = message.text
    .replace(/<snapshot>[\s\S]*?<\/snapshot>\s*/g, '')
    .replace(/^tool:.*$/gm, '')
    .trim();
  const reply = `Done: ${said.slice(0, 160)}.${extra}`;
  for (const word of reply.split(/(?<= )/)) yield { type: 'delta', text: word };
  yield { type: 'text', text: reply };
};

/** What the fake suggests you send next, when suggestions are on. */
export const FAKE_SUGGESTION = 'Run the tests';

/** How many history entries a `resumeAt` point (`<session>#<count>`) keeps. All without one. */
function keptOf(source: FakeSessionRecord, resumeAt: string | undefined): number {
  if (!resumeAt) return source.history.length;
  const [id, count] = resumeAt.split('#');
  const n = Number(count);
  if (id !== source.id || !Number.isInteger(n) || n < 0 || n > source.history.length)
    throw new Error(`No point ${resumeAt} in session ${source.id}.`);
  return n;
}

let counter = 0;
const newSessionId = () => `fake-${Date.now().toString(36)}-${(++counter).toString(36)}`;

export interface FakeProvider extends AgentProvider {
  /** Every session the fake knows, by id (like a real provider's saved sessions). */
  readonly sessions: Map<string, FakeSessionRecord>;
  /** Sessions started through `startSession`, in order. */
  readonly started: SessionOptions[];
  /** Each `refreshMcpServers` a session got: the servers it was asked to read again. */
  readonly refreshed: string[][];
}

export function createFakeProvider(options: FakeProviderOptions = {}): FakeProvider {
  const models = options.models ?? FAKE_MODELS;
  const script = options.script ?? defaultFakeScript;
  const baseContext = options.baseContext ?? 2000;
  const chunkDelayMs = options.chunkDelayMs ?? 0;
  const scale = options.usageScale ?? 1;
  const sessions = new Map<string, FakeSessionRecord>();
  const started: SessionOptions[] = [];
  const refreshed: string[][] = [];
  const capabilities: AgentCapabilities = {
    preToolHook: true,
    permissionCallback: true,
    fork: true,
    mcp: false,
    subagents: false,
    effort: true,
    contextUsage: true,
    compact: true,
    sendNow: true,
    sandbox: false,
    skills: false,
    hostTools: true,
    rollback: true,
    promptSuggestions: true,
    ...options.capabilities,
  };

  const windowOf = (model: string) => models.find((m) => m.id === model)?.contextWindow ?? 200_000;
  const usedBy = (record: FakeSessionRecord) =>
    baseContext +
    tokensOf(record.options.instructions ?? '') +
    record.history.reduce((n, h) => n + tokensOf(h.text), 0);

  function startSession(opts: SessionOptions): AgentSession {
    started.push(opts);
    const events = new AsyncQueue<AgentEvent>();
    let record: FakeSessionRecord | undefined;
    let resolveId!: (id: string) => void;
    const sessionId = new Promise<string>((resolve) => (resolveId = resolve));
    let current: { controller: AbortController; folded: UserMessage[] } | null = null;
    const pending: UserMessage[] = [];
    let closed = false;

    function ensureRecord(): FakeSessionRecord {
      if (record) return record;
      const source = opts.resume ? sessions.get(opts.resume) : undefined;
      if (opts.resume && !source) throw new Error(`No saved session ${opts.resume}.`);
      if (source && !opts.fork) {
        record = source;
        record.options = opts;
        record.model = opts.model;
        record.closed = false;
      } else {
        record = {
          id: newSessionId(),
          options: opts,
          model: opts.model,
          effort: opts.effort,
          // Rolled back (D22.1): only what came before the point it continues from.
          history: source
            ? source.history.slice(0, keptOf(source, opts.resumeAt)).map((h) => ({ ...h }))
            : [],
          received: [],
          folded: [],
          ...(source ? { forkedFrom: source.id } : {}),
          readOnly: Boolean(opts.readOnly),
          turns: 0,
          compactions: 0,
          closed: false,
        };
        sessions.set(record.id, record);
      }
      events.push({
        type: 'session',
        sessionId: record.id,
        model: record.model,
        ...(options.commands ? { commands: options.commands } : {}),
      });
      resolveId(record.id);
      return record;
    }

    async function runTurn(message: UserMessage) {
      const rec = ensureRecord();
      rec.turns++;
      rec.history.push({ role: 'user', text: message.text });
      const controller = new AbortController();
      const turn = { controller, folded: [] as UserMessage[] };
      current = turn;
      const startedAt = Date.now();
      let output = '';
      /** Why the turn failed: a usage limit, or the script threw (a dropped connection). */
      let limited: string | null = null;
      try {
        for await (const event of script({
          message,
          session: rec,
          signal: controller.signal,
          folded: turn.folded,
        })) {
          if (controller.signal.aborted || closed) break;
          if (event.type === 'usage_limit') limited = event.message;
          if (event.type === 'text') {
            output += event.text;
            rec.history.push({ role: 'assistant', text: event.text });
          }
          events.push(event);
          if (chunkDelayMs) await sleep(chunkDelayMs, controller.signal);
        }
      } catch (error) {
        limited = error instanceof Error ? error.message : String(error);
        events.push({ type: 'error', message: limited });
      }
      current = null;
      if (closed) return;
      const interrupted = controller.signal.aborted;
      const usage: Record<string, TokenUsage> = {
        [rec.model]: {
          input: Math.round((tokensOf(message.text) + usedBy(rec)) * scale),
          output: Math.round(tokensOf(output) * scale),
          cacheRead: 0,
          cacheWrite: 0,
        },
      };
      events.push({
        type: 'result',
        ok: !interrupted && !limited,
        reason: interrupted ? 'interrupted' : limited ? 'error' : 'done',
        usage,
        durationMs: Date.now() - startedAt,
        ...(limited && !interrupted ? { errors: [limited] } : {}),
        resumeAt: `${rec.id}#${rec.history.length}`,
      });
      // Like Claude: after the result, and not after a turn that failed or was stopped.
      if (opts.promptSuggestions && capabilities.promptSuggestions && !interrupted && !limited)
        events.push({ type: 'suggestion', text: FAKE_SUGGESTION });
      const next = pending.shift();
      if (next) void runTurn(next);
    }

    return {
      events,
      sessionId,
      send(message) {
        if (closed) throw new Error('The session is closed.');
        ensureRecord().received.push(message);
        if (current && message.now && capabilities.sendNow) {
          current.folded.push(message);
          record!.folded.push(message);
          record!.history.push({ role: 'user', text: message.text });
        } else if (current) pending.push(message);
        else void runTurn(message);
      },
      async interrupt() {
        current?.controller.abort();
      },
      async setModel(model, effort) {
        const rec = ensureRecord();
        rec.model = model;
        if (effort) rec.effort = effort;
      },
      async contextUsage(): Promise<ContextUsage> {
        const rec = ensureRecord();
        return { used: usedBy(rec), window: windowOf(rec.model) };
      },
      async compact() {
        const rec = ensureRecord();
        const before = usedBy(rec);
        const summary = rec.history
          .filter((h) => h.role === 'assistant')
          .slice(-2)
          .map((h) => h.text)
          .join(' ');
        rec.history = [{ role: 'assistant', text: `Summary: ${summary.slice(0, 400)}` }];
        rec.compactions++;
        events.push({ type: 'compact', trigger: 'manual', before, after: usedBy(rec) });
      },
      async refreshMcpServers(serverIds) {
        refreshed.push([...serverIds]);
      },
      async close() {
        if (closed) return;
        closed = true;
        current?.controller.abort();
        if (record) record.closed = true;
        events.end();
      },
    };
  }

  return {
    id: options.id ?? 'fake',
    displayName: options.displayName ?? 'Fake agent',
    capabilities,
    sessions,
    started,
    refreshed,
    models: async () => models,
    ...(options.plan ? { plan: () => options.plan! } : {}),
    ...(options.account !== undefined ? { account: async () => options.account ?? null } : {}),
    ...(options.takeOver === false
      ? {}
      : { takeOverCommand: (sessionId: string) => ['fake-agent', '--resume', sessionId] }),
    startSession,
  };
}

export interface FakeSmallModel extends SmallModelProvider {
  readonly requests: SmallModelRequest[];
}

/**
 * A small model that answers from a function. The default writes a handover-shaped list from
 * the last lines of the prompt.
 */
export function createFakeSmallModel(
  answer: (request: SmallModelRequest) => string = (r) =>
    r.prompt
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-4)
      .map((l) => `- ${l.slice(0, 120)}`)
      .join('\n'),
): FakeSmallModel {
  const requests: SmallModelRequest[] = [];
  return {
    id: 'fake-small',
    displayName: 'Fake small model',
    model: 'fake-small',
    requests,
    async complete(request): Promise<SmallModelResult> {
      requests.push(request);
      const text = answer(request);
      return {
        text,
        model: 'fake-small',
        usage: {
          input: tokensOf(request.system + request.prompt),
          output: tokensOf(text),
          cacheRead: 0,
          cacheWrite: 0,
        },
      };
    },
  };
}
