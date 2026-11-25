/**
 * Replay fixtures (D22.2): the message streams of the `claude` and `claude-cli` release checks,
 * saved as NDJSON with secrets, paths and ids redacted, so tests replay real Claude Code output
 * through Strukt's mapping without spending tokens.
 *
 * The recorder sees every Agent SDK message a session reads (`ClaudeProviderOptions.onSdkMessage`)
 * and keeps a redacted copy:
 * - secrets: every value the caller names, and anything shaped like a key or token (`redactText`);
 * - paths: the folders the caller names (the space, home, temp) become fixed placeholders, and
 *   any other user folder becomes `/replay/home`;
 * - ids: session ids, message uuids, request, message and tool call ids become numbered
 *   placeholders, the same one each time the same id comes back, so the stream stays coherent;
 * - account details (email, organization, account ids) are dropped.
 */
import type { Options, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { AsyncQueue } from '@strukt/providers';
import { redactText } from '@strukt/shared';
import { fileURLToPath } from 'node:url';
import type { QueryFn } from './provider';

/** Where the fixtures live in the repo. Only meaningful in a source checkout. */
export const REPLAYS_DIR = fileURLToPath(new URL('../test/replays/', import.meta.url));

/** The release checks that save a replay, and the file each one writes. */
export const REPLAY_FILES = { claude: 'claude.ndjson', 'claude-cli': 'claude-cli.ndjson' } as const;

/** Keys whose values are ids: each distinct value gets a numbered placeholder. */
const ID_KEYS: Record<string, string> = {
  session_id: 'session',
  uuid: 'uuid',
  parent_uuid: 'uuid',
  user_message_uuid: 'uuid',
  user_message_uuids: 'uuid',
  request_id: 'request',
  tool_use_id: 'toolu',
  parent_tool_use_id: 'toolu',
  task_id: 'task',
  agent_id: 'task',
};

/** Keys dropped wherever they are: who the account belongs to. */
const ACCOUNT_KEYS = new Set([
  'email',
  'emailAddress',
  'email_address',
  'organization',
  'organizationName',
  'organization_name',
  'organizationUuid',
  'organization_uuid',
  'accountUuid',
  'account_uuid',
  'userId',
  'user_id',
]);

/** Ids that can appear inside text too (a tool call's id in its result). */
const ID_PATTERNS: [RegExp, string][] = [
  [/\btoolu_[A-Za-z0-9]{8,}\b/g, 'toolu'],
  [/\bmsg_[A-Za-z0-9]{8,}\b/g, 'msg'],
  [/\breq_[A-Za-z0-9]{8,}\b/g, 'request'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, 'uuid'],
];

export interface ReplayRedaction {
  /** Secret values to take out (keys, tokens): they never reach the file. */
  secrets?: readonly string[];
  /** Folders to replace, longest first, with the placeholder each gets (`/replay/space`). */
  paths?: readonly { path: string; as: string }[];
  /** More cleaning of each string, after the rest (the release checks' own redactor). */
  clean?: (text: string) => string;
}

export interface ReplayRecorder {
  /** Takes one SDK message; hand it to `onSdkMessage`. */
  tap(message: SDKMessage): void;
  /** The redacted stream so far, one message per line. */
  ndjson(): string;
  /** How many messages it holds. */
  readonly size: number;
}

/** A recorder for one or more sessions' streams, redacted as it goes. */
export function createReplayRecorder(redaction: ReplayRedaction = {}): ReplayRecorder {
  const lines: string[] = [];
  const clean = replayCleaner(redaction);
  return {
    tap(message) {
      lines.push(JSON.stringify(clean(message)));
    },
    ndjson: () => (lines.length ? `${lines.join('\n')}\n` : ''),
    get size() {
      return lines.length;
    },
  };
}

/** The function that redacts one message: ids keep their numbering across calls. */
export function replayCleaner(redaction: ReplayRedaction = {}): (message: unknown) => unknown {
  const ids = new Map<string, string>();
  const counts = new Map<string, number>();
  const placeholder = (kind: string, value: string) => {
    const known = ids.get(value);
    if (known) return known;
    const n = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, n);
    const out = `${kind}-${n}`;
    ids.set(value, out);
    return out;
  };
  const secrets = [...(redaction.secrets ?? [])]
    .filter((s) => s.length >= 6)
    .sort((a, b) => b.length - a.length);
  const paths = [...(redaction.paths ?? [])]
    .filter((p) => p.path.length > 1)
    .sort((a, b) => b.path.length - a.path.length);

  function text(value: string): string {
    let out = value;
    for (const s of secrets) out = out.split(s).join('[secret]');
    for (const p of paths) out = out.split(p.path).join(p.as);
    // Any other user folder.
    // Any other user folder, but never one already replaced (`/replay/home/...`).
    out = out.replace(/(?<!\/replay)\/(Users|home)\/[^/\s"'`]+/g, '/replay/home');
    out = out.replace(/\/private\/var\/folders\/[^\s"'`]+?\/T\b/g, '/replay/tmp');
    // Temp folders, also as a piece of a streamed chunk, and Claude Code's socket folder.
    out = out.replace(/\/var\/folders\/[^\s"'`\\]*/g, '/replay/tmp');
    out = out.replace(/\/tmp\/cc-socks\/[^\s"'`\\]*/g, '/replay/tmp/socket');
    // The same folders written as one name, the way Claude Code names its project folders.
    out = out.replace(/-private-var-folders-[A-Za-z0-9_-]+?-T-/g, '-replay-tmp-');
    out = out.replace(/-(Users|home)-[A-Za-z0-9_.]+-/g, '-replay-home-');
    for (const [pattern, kind] of ID_PATTERNS) out = out.replace(pattern, (m) => placeholder(kind, m));
    out = redactText(out);
    return redaction.clean ? redaction.clean(out) : out;
  }

  function walk(value: unknown, key: string | null, depth: number): unknown {
    if (depth > 40) return '[too deep]';
    if (typeof value === 'string') {
      const kind = key ? ID_KEYS[key] : undefined;
      if (kind && value) return placeholder(kind, value);
      // Tool input streamed in pieces: a path split across pieces can't be redacted, and Strukt
      // reads a tool's input from the finished message, so the pieces are left out.
      if (key === 'partial_json') return '';
      // A message or tool call id: `msg_…`, `toolu_…`, or the `id` of a tool_use block.
      if (key === 'id' && /^(msg|toolu|req|srvtoolu)_/.test(value))
        return placeholder(value.split('_')[0]!, value);
      return text(value);
    }
    if (Array.isArray(value)) {
      const kind = key ? ID_KEYS[key] : undefined;
      return value.map((v) =>
        kind && typeof v === 'string' ? placeholder(kind, v) : walk(v, null, depth + 1),
      );
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      // A tool call's id, whatever its shape, so its result's `tool_use_id` matches it.
      const toolCall = /tool_use$/.test(String((value as { type?: unknown }).type ?? ''));
      for (const [k, v] of Object.entries(value)) {
        if (ACCOUNT_KEYS.has(k)) continue;
        out[k] =
          toolCall && k === 'id' && typeof v === 'string' ? placeholder('toolu', v) : walk(v, k, depth + 1);
      }
      return out;
    }
    return value;
  }

  return (message) => walk(message, null, 0);
}

/** Reads a replay file back: one SDK message per line, blank lines skipped. */
export function parseReplay(ndjson: string): SDKMessage[] {
  return ndjson
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, i) => {
      try {
        return JSON.parse(l) as SDKMessage;
      } catch {
        throw new Error(`Replay line ${i + 1} is not JSON.`);
      }
    });
}

/**
 * What kind of SDK message this is, for the mapping check: `type`, plus `subtype` for system
 * messages (`system/init`).
 */
export function messageKind(message: SDKMessage): string {
  const m = message as { type: string; subtype?: string };
  return m.type === 'system' && m.subtype ? `system/${m.subtype}` : m.type;
}

/**
 * Replays a recorded stream as the Agent SDK's `query`, for tests. Each message you send gets the
 * next recorded turn, as Claude Code sent it, with the session's own id in place of the recorded
 * one. Session mechanics the recording can't hold are the replay's: a resumed session keeps its
 * id, a fork gets a new one, and a message with `[slow]` waits after the first answer until it is
 * interrupted, then ends like a stopped turn.
 */
const isInit = (m: SDKMessage) => m.type === 'system' && (m as { subtype?: string }).subtype === 'init';

/**
 * The recorded turns: each runs to its result, and what comes after a result before the next
 * turn's first message (a prompt suggestion) stays with it. The init message is kept apart.
 */
export function replayTurns(messages: SDKMessage[]): { init: SDKMessage | null; turns: SDKMessage[][] } {
  const init = messages.find(isInit) ?? null;
  const turns: SDKMessage[][] = [];
  let current: SDKMessage[] = [];
  let ended = false;
  for (const m of messages) {
    if (isInit(m)) continue;
    const starts = m.type === 'stream_event' || m.type === 'assistant' || m.type === 'user';
    if (ended && starts) {
      turns.push(current);
      current = [];
      ended = false;
    }
    current.push(m);
    if (m.type === 'result') ended = true;
  }
  if (current.length) turns.push(current);
  return { init, turns: turns.filter((t) => t.some((m) => m.type === 'result')) };
}

let n = 0;

export function createReplaySdk(messages: SDKMessage[]): { query: QueryFn; calls: Options[] } {
  const { init, turns } = replayTurns(messages);
  if (!turns.length) throw new Error('The replay has no complete turn.');
  const calls: Options[] = [];
  const query: QueryFn = ({ prompt, options }) => {
    calls.push(options);
    const out = new AsyncQueue<SDKMessage>();
    const sessionId = options.resume && !options.forkSession ? options.resume : `replay-session-${++n}`;
    const own = (m: SDKMessage) => ({ ...m, session_id: sessionId }) as SDKMessage;
    let release: (() => void) | null = null;
    let turn = 0;
    void (async () => {
      let started = false;
      for await (const user of prompt as AsyncIterable<SDKUserMessage>) {
        if (!started) {
          started = true;
          out.push(own(init ?? ({ type: 'system', subtype: 'init', model: options.model } as never)));
        }
        const text = typeof user.message.content === 'string' ? user.message.content : '';
        const recorded = turns[turn++ % turns.length]!;
        if (text.includes('[slow]')) {
          const first = recorded.findIndex((m) => m.type === 'assistant');
          for (const m of recorded.slice(0, first + 1)) out.push(own(m));
          await new Promise<void>((resolve) => (release = resolve));
          const result = recorded.find((m) => m.type === 'result')!;
          out.push(
            own({ ...result, subtype: 'error_during_execution', is_error: true, errors: [] } as never),
          );
          continue;
        }
        for (const m of recorded) out.push(own(m));
      }
      out.end();
    })();
    const iterator = out[Symbol.asyncIterator]();
    const q = {
      next: () => iterator.next(),
      return: () => iterator.return!(),
      throw: (e: unknown) => Promise.reject(e),
      [Symbol.asyncIterator]() {
        return this;
      },
      interrupt: async () => {
        release?.();
        release = null;
      },
      setModel: async () => {},
      applyFlagSettings: async () => {},
      getContextUsage: async () => ({ totalTokens: 20_000, maxTokens: 1_000_000 }),
      close: () => out.end(),
    };
    return q as unknown as Query;
  };
  return { query, calls };
}
