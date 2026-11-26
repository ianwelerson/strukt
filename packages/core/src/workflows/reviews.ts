/**
 * The review requirement (D10.3): a read-only review session reads the branch's own changes after the
 * last commit and lists numbered findings. It passes when a review ran on the current commit
 * with no open findings, or when an earlier review still holds (review-rules.ts).
 */
import { desc, eq, reviews, type Database, type ReviewFinding, type ReviewRow, type Space } from '@strukt/db';
import { reviewAddition } from '../settings';
import {
  branchState,
  commitExists,
  fileChanges,
  filesBetween,
  git,
  linesBetween,
  type FileChange,
} from '@strukt/git';
import { DEFAULT_REVIEW_PROMPT, newId, promptOrDefault, StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { AgentRuntime } from '../ai/runtime';
import type { SettingsService } from '../settings';
import type { SpacesService } from '../spaces';
import type { RequirementResult, WorkflowContext, WorkflowsService } from './engine';
import { decideReview, type ReviewDecision } from './review-rules';

export const ReviewSpaceInput = z
  .object({
    spaceId: z.string().min(1),
    /** Review everything, even when an earlier review still holds. */
    full: z.boolean().default(false),
  })
  .strict();
export const ReviewIdInput = z.object({ reviewId: z.string().min(1) }).strict();
export const FindingInput = z
  .object({ reviewId: z.string().min(1), findingId: z.string().regex(/^F\d{1,3}$/) })
  .strict();
export const SendFindingsInput = z
  .object({
    spaceId: z.string().min(1),
    findingIds: z
      .array(z.string().regex(/^F\d{1,3}$/))
      .max(50)
      .optional(),
  })
  .strict();
export const ListReviewsInput = z.object({ spaceId: z.string().min(1) }).strict();

export type Review = ReviewRow;

/** Who the requirement's session is and what it may do: built in, whatever the review prompt says. */
const REQUIREMENT_ROLE = `You review a change on a branch before it ships. Read the diff you are given and the files around it as needed. Never change a file or run a command that changes anything.`;

/** The answer the requirement reads: built in, so a changed review prompt can't break it. */
const REQUIREMENT_FORMAT = `Answer with one JSON object and nothing else:
{"summary": "one or two sentences: what holds up", "findings": [{"title": "short", "file": "path", "line": 12, "severity": "high" | "med" | "low", "detail": "what is wrong and what to do"}]}
Only list as findings what should be fixed before the change ships. Put smaller points in the summary. An empty findings list means the change is good to ship.`;

/**
 * The review requirement's instructions: the role, then the review prompt (yours from Settings ›
 * Code Review, or the built-in one, as Review with AI uses), then the answer's format.
 */
export function requirementInstructions(prompt?: string): string {
  return [REQUIREMENT_ROLE, promptOrDefault(prompt, DEFAULT_REVIEW_PROMPT), REQUIREMENT_FORMAT].join('\n\n');
}

const MAX_DIFF = 150_000;
const short = (sha: string) => sha.slice(0, 7);

/** Reads the review session's JSON answer; tolerates text around it. */
export function parseReviewAnswer(text: string): {
  summary: string;
  findings: Omit<ReviewFinding, 'id' | 'state'>[];
} {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('The review gave no findings list.');
  const raw = JSON.parse(text.slice(start, end + 1)) as { summary?: unknown; findings?: unknown };
  const list = Array.isArray(raw.findings) ? raw.findings : [];
  return {
    summary: typeof raw.summary === 'string' ? raw.summary.slice(0, 2000) : '',
    findings: list.slice(0, 50).map((f: Record<string, unknown>) => ({
      title: String(f.title ?? 'Finding').slice(0, 200),
      ...(typeof f.file === 'string' && f.file ? { file: f.file.slice(0, 1024) } : {}),
      ...(Number.isInteger(f.line) ? { line: Number(f.line) } : {}),
      severity: f.severity === 'high' || f.severity === 'low' ? f.severity : 'med',
      detail: String(f.detail ?? '').slice(0, 4000),
    })),
  };
}

export interface ReviewsDeps {
  database: Database;
  spaces: SpacesService;
  settings: SettingsService;
  runtime: AgentRuntime;
  workflows: WorkflowsService;
  send: (spaceId: string, text: string) => Promise<unknown>;
  conversing: (spaceId: string) => boolean;
  /** Offline, the AI review waits for the connection (D16.1). */
  offline?: () => boolean;
  onError?: (error: unknown, context: string) => void;
}

export function createReviews(deps: ReviewsDeps) {
  const { database, spaces, workflows } = deps;
  const { db, events } = database;
  const onError = deps.onError ?? (() => {});
  const running = new Map<string, Promise<void>>();

  const row = (id: string): Review => {
    const r = db.select().from(reviews).where(eq(reviews.id, id)).get();
    if (!r) throw new StruktError('NOT_FOUND', 'That review is gone.');
    return r;
  };
  const list = (spaceId: string) =>
    db
      .select()
      .from(reviews)
      .where(eq(reviews.spaceId, spaceId))
      .orderBy(desc(reviews.startedAt), desc(reviews.id))
      .all();
  const lastDone = (spaceId: string) => list(spaceId).find((r) => r.status === 'done');

  // Reviews left running by a daemon that stopped didn't finish.
  db.update(reviews)
    .set({ status: 'error', error: 'Strukt stopped during the review.', endedAt: Date.now() })
    .where(eq(reviews.status, 'running'))
    .run();

  async function headOf(space: Space) {
    const cwd = space.worktreePath;
    if (!cwd) throw new StruktError('CONFLICT', 'This space has no folder yet.');
    const state = await branchState(cwd, space.base);
    return { cwd, state };
  }

  /** What the next review of the space needs to be. */
  async function decide(
    space: Space,
  ): Promise<
    ReviewDecision & { sha: string; baseSha: string; mergeBase: string; cwd: string; current: FileChange[] }
  > {
    const { cwd, state } = await headOf(space);
    const current = await fileChanges(cwd, state.mergeBase, state.head);
    const last = lastDone(space.id);
    let decision: ReviewDecision;
    if (!last || !(await commitExists(cwd, last.sha)) || !(await commitExists(cwd, last.baseSha))) {
      decision = decideReview({
        reviewed: null,
        current,
        baseChanged: new Set(),
        findingFiles: new Set(),
        changedLines: {},
      });
    } else {
      decision = decideReview({
        reviewed: last.files,
        current,
        baseChanged: new Set(await filesBetween(cwd, last.baseSha, state.mergeBase)),
        findingFiles: new Set(last.findings.map((f) => f.file).filter((x): x is string => Boolean(x))),
        changedLines: await linesBetween(cwd, last.sha, state.head),
      });
    }
    return {
      ...decision,
      sha: state.head,
      baseSha: state.mergeBase,
      mergeBase: state.mergeBase,
      cwd,
      current,
    };
  }

  async function review(spaceId: string, full: boolean): Promise<Review> {
    const space = spaces.get(spaceId);
    if (deps.offline?.())
      throw new StruktError('UNAVAILABLE', "You're offline. The AI review runs when you're back.");
    const d = await decide(space);
    if (!d.files.length && d.kind !== 'holds' && !full)
      throw new StruktError('CONFLICT', 'This space has no changes to review yet.');
    const open = list(spaceId).find((r) => r.status === 'running');
    if (open) return open;
    const kind = full || d.kind !== 'focused' ? 'full' : 'focused';
    const { cwd, current: files } = d;
    const reviewFiles = kind === 'full' ? files.map((f) => f.path) : d.files;
    const id = newId('rev');
    db.insert(reviews)
      .values({
        id,
        spaceId,
        sha: d.sha,
        base: space.base,
        baseSha: d.baseSha,
        kind,
        reason: full ? 'You asked for a full review.' : d.reason,
        files,
      })
      .run();
    events.append({
      type: 'review.started',
      subjectType: 'space',
      subjectId: spaceId,
      data: { reviewId: id, kind },
    });
    const job = runSession(id, space, cwd, d.mergeBase, d.sha, reviewFiles, kind).catch((e: unknown) =>
      onError(e, 'running a review'),
    );
    running.set(id, job);
    void job.finally(() => running.delete(id));
    return row(id);
  }

  async function runSession(
    id: string,
    space: Space,
    cwd: string,
    from: string,
    to: string,
    files: string[],
    kind: 'full' | 'focused',
  ): Promise<void> {
    let answer = '';
    let failure: string | null = null;
    try {
      const diff = files.length
        ? (await git(['diff', '--no-renames', from, to, '--', ...files], { cwd })).slice(0, MAX_DIFF)
        : '';
      const spaceSettings = deps.settings.get({ spaceId: space.id });
      const provider = deps.runtime.providerFor(spaceSettings['ai.provider'], 'review');
      const models = await deps.runtime.modelsOf(provider);
      const route = await deps.runtime.route('review', provider, { spaceId: space.id });
      const model = route?.model ?? models.find((m) => m.default)?.id ?? models[0]?.id ?? '';
      const session = provider.startSession({
        cwd,
        model,
        ...(route?.effort ? { effort: route.effort } : {}),
        readOnly: true,
        instructions: requirementInstructions(spaceSettings['review.prompt']) + reviewAddition(spaceSettings),
        ...deps.runtime.sessionExtras(space, provider, 'ask'),
      });
      try {
        session.send({
          text: [
            `Review ${kind === 'full' ? 'the change' : 'these files of the change'} on branch ${space.branch} (${short(from)}..${short(to)}): ${space.title}.`,
            '```diff',
            diff,
            '```',
          ].join('\n'),
        });
        for await (const event of session.events) {
          if (event.type === 'text') answer += (answer ? '\n' : '') + event.text;
          else if (event.type === 'error') failure = event.message;
          else if (event.type === 'result') {
            if (!event.ok) failure ??= event.errors?.join(' ') ?? `The review ended early (${event.reason}).`;
            break;
          }
        }
      } finally {
        await session.close().catch((e: unknown) => onError(e, 'closing a review session'));
      }
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e);
    }
    let parsed: ReturnType<typeof parseReviewAnswer> | null = null;
    if (!failure) {
      try {
        parsed = parseReviewAnswer(answer);
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
      }
    }
    if (!parsed) {
      db.update(reviews)
        .set({ status: 'error', error: failure, endedAt: Date.now() })
        .where(eq(reviews.id, id))
        .run();
    } else {
      // A focused check keeps the open findings of the files it didn't read again.
      const carried =
        kind === 'focused'
          ? (lastDone(space.id)?.findings ?? []).filter(
              (f) => f.state === 'open' && !files.includes(f.file ?? ''),
            )
          : [];
      const findings: ReviewFinding[] = [
        ...carried.map((f) => ({ ...f })),
        ...parsed.findings.map((f) => ({ ...f, id: '', state: 'open' as const })),
      ].map((f, i) => ({ ...f, id: `F${i + 1}` }));
      db.update(reviews)
        .set({ status: 'done', summary: parsed.summary, findings, endedAt: Date.now() })
        .where(eq(reviews.id, id))
        .run();
    }
    events.append({
      type: 'review.finished',
      subjectType: 'space',
      subjectId: space.id,
      data: { reviewId: id, ok: Boolean(parsed), findings: parsed?.findings.length ?? 0 },
    });
    workflows.later(space.id);
  }

  async function requirement(
    ctx: WorkflowContext,
  ): Promise<Omit<RequirementResult, 'requirement' | 'label'>> {
    if (!ctx.settings['requirements.review']) return { status: 'skipped', reason: 'Turned off.' };
    if (ctx.space.runMode === 'fast') return { status: 'skipped', reason: 'Fast skips the review.' };
    const sha = ctx.git?.head;
    if (!sha || !ctx.git?.own.length) return { status: 'pending', reason: 'Nothing to review yet.' };
    const all = list(ctx.space.id);
    const now = all.find((r) => r.sha === sha);
    if (now?.status === 'running') return { status: 'running', reason: 'Reviewing.' };
    if (now?.status === 'done') return verdict(now);
    if (all[0]?.status === 'running') return { status: 'running', reason: 'Reviewing an earlier commit.' };
    const last = lastDone(ctx.space.id);
    if (last) {
      const d = await decide(ctx.space).catch(() => null);
      if (d?.kind === 'holds') {
        const v = verdict(last);
        return v.status === 'passed'
          ? { status: 'skipped', reason: `The review of ${short(last.sha)} still holds: ${d.reason}` }
          : v;
      }
      if (d) return { status: 'pending', reason: `Needs a ${d.kind} review: ${d.reason}`, action: 'run' };
    }
    if (now?.status === 'error')
      return { status: 'failed', reason: `The review failed: ${now.error ?? ''}`.trim(), action: 'run' };
    return { status: 'pending', reason: `Not reviewed after ${short(sha)}.`, action: 'run' };
  }

  function verdict(r: Review): Omit<RequirementResult, 'requirement' | 'label'> {
    const open = r.findings.filter((f) => f.state === 'open');
    if (!open.length) return { status: 'passed', reason: `No open findings. Reviewed ${short(r.sha)}.` };
    return {
      status: 'waiting',
      reason: `${open.length} open finding${open.length === 1 ? '' : 's'}. Fix or dismiss ${open.length === 1 ? 'it' : 'them'}.`,
    };
  }

  workflows.registerRequirement('review', requirement);
  workflows.registerPhase('inspect', {
    async step(ctx, requirements) {
      const g = requirements.find((x) => x.requirement === 'review');
      // The requirement stays open offline; the review starts once the connection is back.
      if (g?.status === 'pending' && g.action === 'run' && deps.offline?.())
        return {
          done: false,
          waiting: true,
          next: "Code review: offline. It runs by itself when you're back online.",
        };
      if (
        g?.status === 'pending' &&
        g.action === 'run' &&
        ctx.git?.own.length &&
        !ctx.busy &&
        !ctx.git.dirty.length
      )
        await review(ctx.space.id, false).catch((e: unknown) => onError(e, 'starting a review'));
      // Decide for me: the findings go to the agent once per review.
      const last = lastDone(ctx.space.id);
      if (
        g?.status === 'waiting' &&
        last &&
        ctx.space.decideMode === 'auto' &&
        deps.conversing(ctx.space.id)
      ) {
        const key = `review:${last.id}`;
        if (!ctx.data.fixes[key]) {
          workflows.patch(ctx.space.id, (x) => {
            x.fixes[key] = 1;
          });
          await sendFindings(ctx.space.id);
        }
      }
      const open = requirements.find((x) => x.status !== 'passed' && x.status !== 'skipped');
      return open
        ? { done: false, next: `${open.label}: ${open.reason}`, waiting: open.status === 'waiting' }
        : { done: true, next: 'The review passed.' };
    },
  });

  async function sendFindings(spaceId: string, ids?: string[]): Promise<{ sent: number }> {
    const last = lastDone(spaceId);
    const findings = (last?.findings ?? []).filter((f) => f.state === 'open' && (!ids || ids.includes(f.id)));
    if (!findings.length) throw new StruktError('CONFLICT', 'There are no open findings to send.');
    await deps.send(
      spaceId,
      [
        'Strukt: the review found these. Fix them, commit, and say what you changed.',
        ...findings.map(
          (f) =>
            `${f.id} (${f.severity}) ${f.title}${f.file ? ` at ${f.file}${f.line ? `:${f.line}` : ''}` : ''}: ${f.detail}`,
        ),
      ].join('\n'),
    );
    events.append({
      type: 'review.findings_sent',
      subjectType: 'space',
      subjectId: spaceId,
      data: { count: findings.length },
    });
    return { sent: findings.length };
  }

  return {
    run: (input: z.input<typeof ReviewSpaceInput>) => {
      const { spaceId, full } = ReviewSpaceInput.parse(input);
      return review(spaceId, full);
    },
    list: (input: z.input<typeof ListReviewsInput>) => {
      const { spaceId } = ListReviewsInput.parse(input);
      spaces.get(spaceId);
      return list(spaceId);
    },
    get: (input: z.input<typeof ReviewIdInput>) => row(ReviewIdInput.parse(input).reviewId),
    latest: (spaceId: string) => list(spaceId)[0],
    /** What the next review would be: holds, focused or full, and why. */
    plan: async (input: z.input<typeof ListReviewsInput>) => {
      const d = await decide(spaces.get(ListReviewsInput.parse(input).spaceId));
      return { kind: d.kind, files: d.files, reason: d.reason };
    },
    /** You decide a finding isn't worth fixing. */
    dismiss(input: z.input<typeof FindingInput>): Review {
      const { reviewId, findingId } = FindingInput.parse(input);
      const r = row(reviewId);
      if (!r.findings.some((f) => f.id === findingId))
        throw new StruktError('NOT_FOUND', `No finding ${findingId}.`);
      db.update(reviews)
        .set({
          findings: r.findings.map((f) => (f.id === findingId ? { ...f, state: 'dismissed' as const } : f)),
        })
        .where(eq(reviews.id, reviewId))
        .run();
      events.append({
        type: 'review.finding_dismissed',
        subjectType: 'space',
        subjectId: r.spaceId,
        data: { reviewId, findingId },
      });
      workflows.later(r.spaceId);
      return row(reviewId);
    },
    /** Sends open findings (or the ones you picked) to the space's agent to fix. */
    send: (input: z.input<typeof SendFindingsInput>) => {
      const { spaceId, findingIds } = SendFindingsInput.parse(input);
      return sendFindings(spaceId, findingIds);
    },
    async idle(): Promise<void> {
      await Promise.all([...running.values()]);
    },
  };
}
export type ReviewsService = ReturnType<typeof createReviews>;
