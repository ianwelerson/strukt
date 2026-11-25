/**
 * Permissions (D26.2): an ACP agent's `session/request_permission` goes to Strukt's tool permit,
 * the same guard and approval cards Claude's tools meet. Its tool call is named the way the guard
 * knows tools (`Bash`, `Read`, `Edit`), so the same rules apply. Strukt never picks an "always"
 * option: it decides each call.
 *
 * Modes: the agent's own modes are sorted into Strukt's three (read-only, ask, auto) by their
 * ids and names. A session asks before tools (Strukt's guard already lets safe calls through) or
 * stays read-only. A mode that skips every check is never picked.
 */
import type { ToolCall, ToolPermit } from '@strukt/providers';
import type {
  PermissionOption,
  RequestPermissionResponse,
  SessionMode,
  ToolCallUpdate,
} from '@agentclientprotocol/sdk/unstable';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** Quotes one word for a shell, only when it needs it. */
export const shellQuote = (w: string): string =>
  /^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`;

const SHELLS = new Set(['sh', 'bash', 'zsh', '/bin/sh', '/bin/bash', '/bin/zsh', '/usr/bin/env bash']);

/**
 * A command as one line of shell for the guard: a shell's `-c` script as it is, else the command
 * and its arguments quoted.
 */
export function commandText(command: string, args: readonly string[] = []): string {
  const flag = args.findIndex((a) => a === '-c' || a === '-lc');
  if (SHELLS.has(command) && flag >= 0 && args[flag + 1] !== undefined) return args[flag + 1]!;
  if (!args.length) return command;
  return [command, ...args].map(shellQuote).join(' ');
}

/** The command an execute call runs, from its raw input or its title. */
function commandOf(input: Record<string, unknown>, title: string | undefined): string | undefined {
  const c = input.command ?? input.cmd;
  if (Array.isArray(c) && c.every((w) => typeof w === 'string'))
    return commandText(c[0] as string, c.slice(1) as string[]);
  if (typeof c === 'string') {
    const args = Array.isArray(input.args)
      ? input.args.filter((a): a is string => typeof a === 'string')
      : [];
    return commandText(c, args);
  }
  return title;
}

/** The tool call as the permit sees it: Strukt's tool names and the inputs its guard reads. */
export function permitCallOf(tc: ToolCallUpdate): ToolCall {
  const raw = (tc.rawInput && typeof tc.rawInput === 'object' ? tc.rawInput : {}) as Record<string, unknown>;
  const path =
    str(raw.file_path) ?? str(raw.path) ?? str(raw.abs_path) ?? str(raw.filePath) ?? tc.locations?.[0]?.path;
  const diffPath = tc.content?.find((c) => c.type === 'diff');
  const id = tc.toolCallId;
  switch (tc.kind) {
    case 'execute':
      return { tool: 'Bash', input: { command: commandOf(raw, tc.title ?? undefined) ?? '' }, id };
    case 'read':
      return { tool: 'Read', input: { file_path: path ?? '' }, id };
    case 'search':
      return { tool: 'Grep', input: { ...raw, ...(path ? { path } : {}) }, id };
    case 'edit':
    case 'delete':
    case 'move': {
      const file = path ?? (diffPath?.type === 'diff' ? diffPath.path : undefined);
      return { tool: 'Edit', input: { ...raw, file_path: file ?? '' }, id };
    }
    case 'fetch':
      return { tool: 'WebFetch', input: raw, id };
    default:
      return { tool: tc.name ?? tc.title ?? 'Tool', input: raw, id };
  }
}

const pick = (options: readonly PermissionOption[], kind: PermissionOption['kind']) =>
  options.find((o) => o.kind === kind);

/** The option to answer with: once, never always. */
export function optionFor(
  options: readonly PermissionOption[],
  allow: boolean,
): PermissionOption | undefined {
  return allow
    ? (pick(options, 'allow_once') ?? pick(options, 'allow_always'))
    : (pick(options, 'reject_once') ?? pick(options, 'reject_always'));
}

const answer = (options: readonly PermissionOption[], allow: boolean): RequestPermissionResponse => {
  const o = optionFor(options, allow);
  return o
    ? { outcome: { outcome: 'selected', optionId: o.optionId } }
    : { outcome: { outcome: 'cancelled' } };
};

export interface PermissionContext {
  permit?: ToolPermit;
  readOnly: boolean;
  signal: AbortSignal;
  /** Called with a command you allowed, so running it through Strukt's terminal doesn't ask again. */
  onAllowed?: (call: ToolCall) => void;
}

/**
 * Answers a permission request through the permit: its deny refuses, its allow allows once, and
 * its ask shows an approval card and waits. Without a permit only reads are allowed.
 */
export async function decidePermission(
  tc: ToolCallUpdate,
  options: readonly PermissionOption[],
  ctx: PermissionContext,
): Promise<RequestPermissionResponse> {
  if (ctx.signal.aborted) return { outcome: { outcome: 'cancelled' } };
  // Thinking has no effect outside the session.
  if (tc.kind === 'think') return answer(options, true);
  // Leaving a read-only session's mode is never allowed.
  if (tc.kind === 'switch_mode' && ctx.readOnly) return answer(options, false);
  const call = permitCallOf(tc);
  if (!ctx.permit) return answer(options, tc.kind === 'read' || tc.kind === 'search');
  let verdict;
  try {
    verdict = ctx.permit.check(call);
  } catch {
    return answer(options, false);
  }
  if (verdict.decision === 'deny') return answer(options, false);
  if (verdict.decision === 'allow') {
    ctx.onAllowed?.(call);
    return answer(options, true);
  }
  const decided = await ctx.permit.approve(call, verdict.reason, ctx.signal);
  if (ctx.signal.aborted) return { outcome: { outcome: 'cancelled' } };
  if (decided.allow) ctx.onAllowed?.(call);
  return answer(options, decided.allow);
}

/** Strukt's three modes, plus one Strukt never picks. */
export type ModeClass = 'read-only' | 'ask' | 'auto' | 'unrestricted';

/** Which of Strukt's modes an agent's mode is, from its id and name. */
export function classifyMode(mode: Pick<SessionMode, 'id' | 'name'>): ModeClass {
  const s = `${mode.id} ${mode.name}`.toLowerCase();
  if (/bypass|yolo|full[-_ ]?access|dangerous|unrestricted|no[-_ ]?approval|skip/.test(s))
    return 'unrestricted';
  if (/read[-_ ]?only|readonly|\bplan\b|chat only/.test(s)) return 'read-only';
  if (/auto|accept|agent mode|supervised[-_ ]?auto|trusted/.test(s)) return 'auto';
  return 'ask';
}

/**
 * The agent's mode for a session: read-only when Strukt wants it and the agent has one, else one
 * that asks. Null when no mode fits (the agent keeps its own; an unrestricted one never stays).
 */
export function modeFor(
  modes: readonly SessionMode[],
  want: 'read-only' | 'ask' | 'auto',
): SessionMode | null {
  const of = (c: ModeClass) => modes.find((m) => classifyMode(m) === c) ?? null;
  if (want === 'read-only') return of('read-only') ?? of('ask');
  if (want === 'auto') return of('auto') ?? of('ask');
  return of('ask') ?? of('read-only');
}
