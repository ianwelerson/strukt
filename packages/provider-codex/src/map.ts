/**
 * Codex's items and reports as Strukt's events (D25.3, D25.8). Commands, file changes, MCP calls
 * and web searches become tool calls named the way Strukt's guard knows tools (`Bash`, `Edit`,
 * `mcp__server__tool`, `WebSearch`). Token usage comes from Codex's own reports, and its rate
 * limits become the limits screen's windows.
 */
import type { AccountWindow, AgentErrorCode, AgentEvent, TokenUsage, ToolDiff } from '@strukt/providers';
import type {
  FileUpdateChange,
  RateLimitSnapshot,
  RateLimitWindow,
  ThreadItem,
  TokenUsageBreakdown,
  TurnError,
} from './protocol';

/** Longest span of text a diff hunk keeps. */
const HUNK_TEXT = 2000;
/** Longest tool output kept on a tool result. */
const OUTPUT = 20_000;

/** What one unified diff changes, as Strukt shows an edit. */
export function diffOf(file: string, diff: string): ToolDiff {
  const hunks: ToolDiff['hunks'] = [];
  let added = 0;
  let removed = 0;
  let old: string[] = [];
  let neu: string[] = [];
  const flush = () => {
    if (old.length || neu.length)
      hunks.push({ old: old.join('\n').slice(0, HUNK_TEXT), new: neu.join('\n').slice(0, HUNK_TEXT) });
    old = [];
    neu = [];
  };
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('@@')) {
      flush();
      continue;
    }
    if (line.startsWith('+')) {
      added++;
      neu.push(line.slice(1));
    } else if (line.startsWith('-')) {
      removed++;
      old.push(line.slice(1));
    } else if (line.startsWith(' ')) {
      // A context line ends a run of changes inside a hunk.
      if (old.length || neu.length) flush();
    }
  }
  flush();
  return { file, hunks, added, removed };
}

/** A tool call as Strukt's guard and timeline name it, from a Codex item. Null for other items. */
export function toolOf(
  item: ThreadItem,
): { name: string; input: Record<string, unknown>; diff?: ToolDiff } | null {
  switch (item.type) {
    case 'commandExecution': {
      const c = item as Extract<ThreadItem, { type: 'commandExecution' }>;
      return { name: 'Bash', input: { command: c.command, cwd: c.cwd } };
    }
    case 'fileChange': {
      const f = item as Extract<ThreadItem, { type: 'fileChange' }>;
      const first = f.changes[0];
      return {
        name: 'Edit',
        input: { file_path: first?.path ?? '', files: f.changes.map((c) => c.path) },
        ...(first ? { diff: diffOf(first.path, first.diff) } : {}),
      };
    }
    case 'mcpToolCall': {
      const m = item as Extract<ThreadItem, { type: 'mcpToolCall' }>;
      const args =
        m.arguments && typeof m.arguments === 'object' ? (m.arguments as Record<string, unknown>) : {};
      return { name: `mcp__${m.server}__${m.tool}`, input: args };
    }
    case 'webSearch': {
      const w = item as Extract<ThreadItem, { type: 'webSearch' }>;
      return { name: 'WebSearch', input: { query: w.query } };
    }
    default:
      return null;
  }
}

/** The text of an MCP tool's content blocks. */
function contentText(content: unknown[] | undefined): string {
  return (content ?? [])
    .map((c) =>
      c && typeof c === 'object' && 'text' in c && typeof c.text === 'string' ? c.text : JSON.stringify(c),
    )
    .join('\n');
}

/** How a finished item went, as a tool result. Null for items that aren't tool calls. */
export function resultOf(item: ThreadItem): { ok: boolean; output: string } | null {
  switch (item.type) {
    case 'commandExecution': {
      const c = item as Extract<ThreadItem, { type: 'commandExecution' }>;
      if (c.status === 'declined') return { ok: false, output: 'Not run: the command was declined.' };
      const out = (c.aggregatedOutput ?? '').slice(-OUTPUT);
      const exit = c.exitCode ?? (c.status === 'completed' ? 0 : 1);
      return { ok: c.status === 'completed' && exit === 0, output: `${out}${out ? '\n' : ''}[exit ${exit}]` };
    }
    case 'fileChange': {
      const f = item as Extract<ThreadItem, { type: 'fileChange' }>;
      if (f.status === 'declined') return { ok: false, output: 'Not changed: the edit was declined.' };
      const files = f.changes.map((c) => c.path).join(', ');
      return f.status === 'completed'
        ? { ok: true, output: `Changed ${files}.` }
        : { ok: false, output: `Couldn’t change ${files}.` };
    }
    case 'mcpToolCall': {
      const m = item as Extract<ThreadItem, { type: 'mcpToolCall' }>;
      if (m.error) return { ok: false, output: m.error.message };
      return { ok: m.status === 'completed', output: contentText(m.result?.content).slice(0, OUTPUT) };
    }
    case 'webSearch':
      return { ok: true, output: '' };
    default:
      return null;
  }
}

/** The files a change touches, for the guard: each path, and where a move goes. */
export const changedPaths = (changes: readonly FileUpdateChange[]): string[] =>
  changes.flatMap((c) => [c.path, ...(c.kind.move_path ? [c.kind.move_path] : [])]);

/**
 * Codex's token counts as Strukt's. Codex counts cached input inside its input, so the cached part
 * moves to `cacheRead`, and cache writes, when it reports them, to `cacheWrite`. Reasoning tokens
 * are already in its output.
 */
export function tokensOf(b: TokenUsageBreakdown): TokenUsage {
  const cacheRead = Math.max(0, b.cachedInputTokens);
  const cacheWrite = Math.max(0, b.cacheWriteInputTokens ?? 0);
  return {
    input: Math.max(0, b.inputTokens - cacheRead - cacheWrite),
    output: Math.max(0, b.outputTokens),
    cacheRead,
    cacheWrite,
  };
}

/** What a turn used: Codex's running total now, less the total before the turn. */
export function usageSince(now: TokenUsage, before: TokenUsage): TokenUsage {
  // A total below the one before means Codex started counting again: all of it is new.
  if (now.input + now.output + now.cacheRead < before.input + before.output + before.cacheRead) return now;
  return {
    input: Math.max(0, now.input - before.input),
    output: Math.max(0, now.output - before.output),
    cacheRead: Math.max(0, now.cacheRead - before.cacheRead),
    cacheWrite: Math.max(0, now.cacheWrite - before.cacheWrite),
  };
}

export const NO_TOKENS: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** A rate limit window in words: "5-hour limit", "weekly limit". */
export function windowLabel(mins: number | null | undefined): string {
  if (!mins) return 'rate limit';
  if (mins === 10_080) return 'weekly limit';
  if (mins % 1440 === 0) return `${mins / 1440}-day limit`;
  if (mins % 60 === 0) return `${mins / 60}-hour limit`;
  return `${mins}-minute limit`;
}

const windowsOf = (s: RateLimitSnapshot): RateLimitWindow[] =>
  [s.primary, s.secondary].filter((w): w is RateLimitWindow => Boolean(w));

const resetMs = (w: RateLimitWindow) => (w.resetsAt ? w.resetsAt * 1000 : undefined);

/** Codex's rate limits as `rate_limit` events, one per window (the limits screen). */
export function rateLimitEvents(s: RateLimitSnapshot): Extract<AgentEvent, { type: 'rate_limit' }>[] {
  return windowsOf(s).map((w) => {
    const at = resetMs(w);
    return {
      type: 'rate_limit',
      limit: windowLabel(w.windowDurationMins),
      used: Math.min(1, Math.max(0, w.usedPercent / 100)),
      ...(at ? { resetsAt: at } : {}),
    };
  });
}

/** The account's usage windows, for `account()`. */
export function accountWindows(s: RateLimitSnapshot | null | undefined): AccountWindow[] {
  if (!s) return [];
  return windowsOf(s).map((w) => {
    const at = resetMs(w);
    return {
      ...(w.windowDurationMins ? { key: `${w.windowDurationMins}m` } : {}),
      limit: windowLabel(w.windowDurationMins),
      used: Math.min(1, Math.max(0, w.usedPercent / 100)),
      ...(at ? { resetsAt: at } : {}),
    };
  });
}

/** When the fullest window resets, when Codex said. */
export function resetOf(s: RateLimitSnapshot | null | undefined): number | undefined {
  if (!s) return undefined;
  const full = windowsOf(s).sort((a, b) => b.usedPercent - a.usedPercent)[0];
  return full ? resetMs(full) : undefined;
}

const LIMITS: Record<string, string> = {
  usageLimitExceeded: 'usage limit',
  rateLimitExceeded: 'rate limit',
  sessionBudgetExceeded: 'session budget',
  apiKeySpendLimitExceeded: 'spending limit',
  projectSpendLimitExceeded: 'spending limit',
  organizationSpendLimitExceeded: 'spending limit',
};

const CODES: Record<string, AgentErrorCode> = {
  unauthorized: 'auth',
  modelNotFound: 'model_not_found',
  badRequest: 'invalid_request',
  serverOverloaded: 'overloaded',
  internalServerError: 'server',
  contextWindowExceeded: 'invalid_request',
};

/** The kind of a turn error: its `codexErrorInfo` name, or the key of its object form. */
export function errorKind(e: Pick<TurnError, 'codexErrorInfo'>): string | null {
  const info = e.codexErrorInfo;
  if (!info) return null;
  if (typeof info === 'string') return info;
  return Object.keys(info)[0] ?? null;
}

export const signInMessage = (name: string) =>
  `${name} isn’t signed in. Add an OpenAI API key on its card in Settings › Connections › Experimental integrations.`;

/**
 * A turn error as an event: a usage limit (a pause card) for a limit, a sign-in error, or the
 * error with Codex's words.
 */
export function errorEvent(
  e: TurnError,
  name: string,
  limits: RateLimitSnapshot | null,
): Extract<AgentEvent, { type: 'error' }> | Extract<AgentEvent, { type: 'usage_limit' }> {
  const kind = errorKind(e);
  const limit = kind ? LIMITS[kind] : undefined;
  if (limit) {
    const resetsAt = resetOf(limits);
    const spend = limit === 'spending limit';
    return {
      type: 'usage_limit',
      limit,
      message: spend
        ? `${name} reached the key’s spending limit. Raise it with OpenAI, then carry on.`
        : `${name} reached its ${limit}. Strukt carries on after the wait.`,
      ...(resetsAt ? { resetsAt } : {}),
    };
  }
  if (kind === 'unauthorized') return { type: 'error', code: 'auth', message: signInMessage(name) };
  if (kind === 'contextWindowExceeded')
    return {
      type: 'error',
      code: 'invalid_request',
      message: `${name}’s context is full. Compact the chat or start a new one.`,
    };
  const code = kind ? CODES[kind] : undefined;
  return { type: 'error', message: `${name}: ${e.message}`, ...(code ? { code } : {}) };
}
