/**
 * Approvals through the tool permit (D25.5). Sessions run with `approvalPolicy: "untrusted"`, so
 * Codex asks before every command it doesn't trust as read-only, before every file change and
 * before it widens its permissions. Each request goes to Strukt's permit, named the way the guard
 * knows tools (`Bash`, `Edit`), so the same rules and approval cards apply. Strukt answers `accept`
 * or `decline` for each call and never `acceptForSession`: it decides every call itself.
 *
 * The spike's answer, from the protocol (v2, codex-cli 0.173.0): with `untrusted`, a command Codex
 * trusts as read-only (`ls`, `cat`, `rg` and the like) runs without a request, so it never reaches
 * the permit. It still shows as a tool call and runs inside Strukt's sandbox. Codex's hooks run
 * inside Codex and can't hand a call to Strukt, so they can't act as a pre-tool hook: they stay
 * protected state (D25.4). Both are gaps on its card.
 */
import type { QuestionPrompt, ToolCall, ToolPermit } from '@strukt/providers';
import { changedPaths } from './map';
import type {
  ApprovalDecision,
  CommandApprovalParams,
  ElicitationParams,
  FileChangeApprovalParams,
  FileUpdateChange,
  PermissionsApprovalParams,
  UserInputParams,
} from './protocol';

export interface ApprovalContext {
  permit?: ToolPermit;
  /** The session may read but never change files or widen what it may do. */
  readOnly: boolean;
  /** Aborts with the turn or the session: a card waiting on it ends, and Codex hears `cancel`. */
  signal: AbortSignal;
  /** The changes Codex announced for a file change item, by its id. */
  changes(itemId: string): readonly FileUpdateChange[] | undefined;
}

/**
 * Decides calls through the permit: any deny refuses, all allowed passes, else the first that asks
 * shows an approval card. Without a permit nothing runs. `cancel` when the turn or session ended.
 */
async function decide(calls: ToolCall[], ctx: ApprovalContext): Promise<ApprovalDecision> {
  if (ctx.signal.aborted) return 'cancel';
  if (!ctx.permit || !calls.length) return 'decline';
  let ask: { call: ToolCall; reason: string } | null = null;
  for (const call of calls) {
    let verdict;
    try {
      verdict = ctx.permit.check(call);
    } catch {
      return 'decline';
    }
    if (verdict.decision === 'deny') return 'decline';
    if (verdict.decision === 'ask' && !ask) ask = { call, reason: verdict.reason };
  }
  if (!ask) return 'accept';
  const decided = await ctx.permit.approve(ask.call, ask.reason, ctx.signal);
  if (ctx.signal.aborted) return 'cancel';
  return decided.allow ? 'accept' : 'decline';
}

/** The command as the permit sees it. */
export const commandCall = (p: CommandApprovalParams): ToolCall => ({
  tool: 'Bash',
  input: { command: p.command ?? '', ...(p.cwd ? { cwd: p.cwd } : {}) },
  id: p.itemId,
});

export async function decideCommand(
  p: CommandApprovalParams,
  ctx: ApprovalContext,
): Promise<{ decision: ApprovalDecision }> {
  return { decision: await decide([commandCall(p)], ctx) };
}

/**
 * A file change: one `Edit` per file it touches, from the item Codex announced before asking. A
 * change Strukt didn't see announced is declined: the permit can't judge a file it can't name.
 */
export async function decideFileChange(
  p: FileChangeApprovalParams,
  ctx: ApprovalContext,
): Promise<{ decision: ApprovalDecision }> {
  if (ctx.signal.aborted) return { decision: 'cancel' };
  if (ctx.readOnly) return { decision: 'decline' };
  const changes = ctx.changes(p.itemId);
  if (!changes?.length) return { decision: 'decline' };
  const calls = changedPaths(changes).map((file) => ({
    tool: 'Edit',
    input: { file_path: file, ...(p.grantRoot ? { grant_root: p.grantRoot } : {}) },
    id: p.itemId,
  }));
  return { decision: await decide(calls, ctx) };
}

/**
 * Codex asking for more than its sandbox allows (writes elsewhere, the network). Strukt's own
 * sandbox stays as it is whatever Codex is granted, so this only decides whether Codex tries. It
 * goes to the permit as one call that names what it wants, never in a read-only session.
 */
export async function decidePermissions(
  p: PermissionsApprovalParams,
  ctx: ApprovalContext,
): Promise<{ permissions: PermissionsApprovalParams['permissions']; scope: 'turn' }> {
  const none = { permissions: {}, scope: 'turn' as const };
  if (ctx.readOnly) return none;
  const decision = await decide(
    [
      {
        tool: 'RequestPermissions',
        input: { reason: p.reason ?? '', cwd: p.cwd, permissions: p.permissions },
        id: p.itemId,
      },
    ],
    ctx,
  );
  return decision === 'accept' ? { permissions: p.permissions, scope: 'turn' } : none;
}

/** Codex's own questions as question cards, answered by their ids. */
export async function answerQuestions(
  p: UserInputParams,
  ctx: ApprovalContext,
): Promise<{ answers: Record<string, { answers: string[] }> }> {
  if (!ctx.permit || ctx.signal.aborted) return { answers: {} };
  const prompts: QuestionPrompt[] = p.questions.map((q) => ({
    question: q.question,
    ...(q.header && q.header !== q.question ? { detail: q.header } : {}),
    options: (q.options ?? []).map((o) => ({
      label: o.label,
      ...(o.description ? { description: o.description } : {}),
    })),
  }));
  const answered = await ctx.permit.ask(prompts, ctx.signal);
  if (!answered) return { answers: {} };
  const answers: Record<string, { answers: string[] }> = {};
  for (const q of p.questions) {
    const a = answered[q.question];
    if (a !== undefined) answers[q.id] = { answers: [a] };
  }
  return { answers };
}

const ACCEPT = 'Accept';
const DECLINE = 'Decline';

/** Whether an elicitation's form asks for fields Strukt can't fill on a card. */
function asksForFields(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return false;
  const props = (schema as { properties?: unknown }).properties;
  return Boolean(props && typeof props === 'object' && Object.keys(props).length);
}

/**
 * An MCP server asking you something through Codex: a yes or no card you always answer yourself.
 * A form with fields or a link to open is declined: Strukt shows neither on a card yet.
 */
export async function answerElicitation(
  p: ElicitationParams,
  ctx: ApprovalContext,
): Promise<{ action: 'accept' | 'decline' | 'cancel'; content?: Record<string, never> }> {
  if (ctx.signal.aborted) return { action: 'cancel' };
  if (!ctx.permit || p.mode === 'url' || asksForFields(p.requestedSchema)) return { action: 'decline' };
  const question = `${p.serverName}: ${p.message}`;
  const answered = await ctx.permit.ask(
    [{ question, external: true, options: [{ label: ACCEPT }, { label: DECLINE }] }],
    ctx.signal,
  );
  if (ctx.signal.aborted) return { action: 'cancel' };
  return answered?.[question] === ACCEPT ? { action: 'accept', content: {} } : { action: 'decline' };
}
