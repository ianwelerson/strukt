/**
 * Local checks (D10.2): the project's checks on the commit a space points at. A project has at
 * most one run going. A pass is what lets Strukt push that commit (the push requirement in spaces/push.ts). A commit that
 * failed once and passes when run again is called flaky.
 */
import {
  and,
  checkRuns,
  desc,
  eq,
  inArray,
  type CheckCommandResult,
  type CheckRunRow,
  type Database,
} from '@strukt/db';
import { headSha } from '@strukt/git';
import { newId, StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { ProjectsService } from '../projects';
import type { SpacesService } from '../spaces';
import type { PushesService } from '../spaces/push';
import { NO_CHECKS_NOTE } from './checkText';
import type { RequirementResult, WorkflowsService } from './engine';

/** What runs the commands (@strukt/verify's local CI; core doesn't import it, same layer). */
export type ChecksRunner = (req: {
  cwd: string;
  sha: string;
  commands: readonly string[];
  signal?: AbortSignal;
  onUpdate?: (commands: CheckCommandResult[]) => void;
  /** Carried as the space marker on every command, so the governor counts them. */
  spaceId?: string;
  /** Longest a command may run, and run without output (the space's settings). */
  timeoutMs?: number;
  silenceMs?: number;
}) => Promise<{
  status: 'passed' | 'failed' | 'stopped' | 'timed_out' | 'error';
  commands: CheckCommandResult[];
  rewrote: string[];
  error?: string;
}>;

export const RunChecksInput = z.object({ spaceId: z.string().min(1) }).strict();
export const CheckRunIdInput = z.object({ runId: z.string().min(1) }).strict();
export const ListChecksInput = z
  .object({ spaceId: z.string().min(1), limit: z.number().int().min(1).max(100).default(10) })
  .strict();

export type CheckRun = CheckRunRow;

/** Commands from the project's checks setting: one per line. */
export const commandsOf = (setting: string | undefined) =>
  (setting ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

const short = (sha: string) => sha.slice(0, 7);

/** Automatic fix requests per failing commit before the space waits for you. */
const MAX_FIXES = 2;

export interface ChecksDeps {
  database: Database;
  spaces: SpacesService;
  projects: ProjectsService;
  pushes: PushesService;
  workflows: WorkflowsService;
  runner?: ChecksRunner;
  send: (spaceId: string, text: string) => Promise<unknown>;
  conversing: (spaceId: string) => boolean;
  /** A space's limits per command, from its settings (project and space override the app). */
  limits?: (spaceId: string) => { timeoutMs: number; silenceMs: number };
  onError?: (error: unknown, context: string) => void;
}

export function createChecks(deps: ChecksDeps) {
  const { database, spaces, workflows } = deps;
  const { db, events } = database;
  const onError = deps.onError ?? (() => {});
  /** One run at a time per project: the tail of each project's chain. */
  const lanes = new Map<string, Promise<unknown>>();
  const controllers = new Map<string, AbortController>();
  /** Who waits for a run to end (`finished`), by run id. */
  const waiters = new Map<string, ((run: CheckRun) => void)[]>();

  const row = (id: string): CheckRun => {
    const r = db.select().from(checkRuns).where(eq(checkRuns.id, id)).get();
    if (!r) throw new StruktError('NOT_FOUND', 'That checks run is gone.');
    return r;
  };

  const inFlight = (r: CheckRun) => r.status === 'queued' || r.status === 'running';

  /** Wakes everyone waiting on a run that has ended. */
  function settle(id: string): void {
    const list = waiters.get(id);
    if (!list) return;
    const r = row(id);
    if (inFlight(r)) return;
    waiters.delete(id);
    for (const resolve of list) resolve(r);
  }

  /** Resolves with the run once it has ended (passed, failed, stopped…), right away if it has. */
  function finished(runId: string): Promise<CheckRun> {
    const r = row(runId);
    if (!inFlight(r)) return Promise.resolve(r);
    return new Promise((resolve) => {
      const list = waiters.get(runId) ?? [];
      list.push(resolve);
      waiters.set(runId, list);
    });
  }

  function forSha(spaceId: string, sha: string): CheckRun | undefined {
    return db
      .select()
      .from(checkRuns)
      .where(and(eq(checkRuns.spaceId, spaceId), eq(checkRuns.sha, sha)))
      .orderBy(desc(checkRuns.createdAt))
      .limit(1)
      .get();
  }

  // Runs left open by a daemon that stopped didn't finish.
  db.update(checkRuns)
    .set({ status: 'stopped', error: 'Strukt stopped while the checks ran.', endedAt: Date.now() })
    .where(inArray(checkRuns.status, ['queued', 'running']))
    .run();

  async function execute(id: string): Promise<void> {
    const run = row(id);
    if (run.status !== 'queued') return;
    const space = spaces.get(run.spaceId);
    const controller = new AbortController();
    controllers.set(id, controller);
    db.update(checkRuns).set({ status: 'running', startedAt: Date.now() }).where(eq(checkRuns.id, id)).run();
    events.append({
      type: 'checks.started',
      subjectType: 'space',
      subjectId: space.id,
      data: { runId: id, sha: run.sha },
    });
    let result: Awaited<ReturnType<ChecksRunner>>;
    try {
      if (!deps.runner) throw new Error('No checks runner is set up in this process.');
      if (!space.worktreePath) throw new Error('The space has no folder.');
      result = await deps.runner({
        cwd: space.worktreePath,
        sha: run.sha,
        spaceId: space.id,
        ...deps.limits?.(space.id),
        commands: run.commands.map((c) => c.command),
        signal: controller.signal,
        onUpdate: (commands) => db.update(checkRuns).set({ commands }).where(eq(checkRuns.id, id)).run(),
      });
    } catch (e) {
      result = {
        status: 'error',
        commands: run.commands,
        rewrote: [],
        error: e instanceof Error ? e.message : String(e),
      };
    } finally {
      controllers.delete(id);
    }
    const passed = result.status === 'passed';
    const earlierFail = db
      .select({ id: checkRuns.id })
      .from(checkRuns)
      .where(
        and(eq(checkRuns.spaceId, run.spaceId), eq(checkRuns.sha, run.sha), eq(checkRuns.status, 'failed')),
      )
      .get();
    const flaky = passed && Boolean(earlierFail);
    db.update(checkRuns)
      .set({
        status: result.status,
        commands: result.commands,
        rewrote: result.rewrote,
        flaky,
        error: result.error ?? null,
        endedAt: Date.now(),
      })
      .where(eq(checkRuns.id, id))
      .run();
    if (result.status === 'passed' || result.status === 'failed')
      deps.pushes.recordChecks(run.spaceId, {
        sha: run.sha,
        passed,
        summary: run.commands.map((c) => c.command).join(', '),
      });
    events.append({
      type: 'checks.finished',
      subjectType: 'space',
      subjectId: run.spaceId,
      data: { runId: id, sha: run.sha, status: result.status, flaky, rewrote: result.rewrote },
    });
    workflows.later(run.spaceId);
  }

  /** Starts the checks on the space's current commit, or returns the run already on it. */
  async function start(spaceId: string): Promise<CheckRun> {
    const space = spaces.get(spaceId);
    if (!space.worktreePath) throw new StruktError('CONFLICT', 'This space has no folder yet.');
    const sha = await headSha(space.worktreePath);
    if (!sha) throw new StruktError('CONFLICT', 'This space has no commit to check yet.');
    const existing = forSha(spaceId, sha);
    if (existing && (existing.status === 'queued' || existing.status === 'running')) return existing;
    const commands = commandsOf(deps.projects.get(space.projectId).commands.checks);
    if (!commands.length)
      throw new StruktError(
        'CONFLICT',
        "This project has no checks yet. Add them in the project's settings under Each space › Checks.",
      );
    const id = newId('chk');
    db.insert(checkRuns)
      .values({
        id,
        spaceId,
        projectId: space.projectId,
        sha,
        commands: commands.map((command) => ({
          command,
          status: 'queued',
          exitCode: null,
          durationMs: 0,
          tail: '',
        })),
      })
      .run();
    const lane = lanes.get(space.projectId) ?? Promise.resolve();
    const next = lane
      .catch(() => {})
      .then(() => execute(id))
      .catch((e: unknown) => {
        onError(e, 'running local checks');
        // A run that broke before it could record its end ends here, so nothing waits forever.
        const r = db.select().from(checkRuns).where(eq(checkRuns.id, id)).get();
        if (r && inFlight(r))
          db.update(checkRuns)
            .set({
              status: 'error',
              error: e instanceof Error ? e.message : String(e),
              endedAt: Date.now(),
            })
            .where(eq(checkRuns.id, id))
            .run();
      })
      .finally(() => settle(id));
    lanes.set(space.projectId, next);
    return row(id);
  }

  workflows.registerRequirement('local_checks', async (ctx) => {
    const commands = commandsOf(deps.projects.get(ctx.space.projectId).commands.checks);
    // No checks (ADR 0007, 9 November 2026): never a pass. The push and the PR are yours, and
    // once you opened it the requirement stands aside with that reason.
    if (!commands.length)
      return ctx.space.pr
        ? {
            status: 'skipped',
            reason: 'No checks set for this project. You pushed and opened the PR yourself.',
          }
        : { status: 'waiting', reason: NO_CHECKS_NOTE };
    const sha = ctx.git?.head;
    if (!sha) return { status: 'pending', reason: 'No commit to check yet.' };
    const run = forSha(ctx.space.id, sha);
    if (!run && ctx.settings['prs.runCiOnce'])
      return {
        status: 'pending',
        reason: 'Runs once on the final commit, after the other requirements pass (Run CI once).',
        action: 'run',
      };
    return requirementOf(run, sha);
  });

  function requirementOf(
    run: CheckRun | undefined,
    sha: string,
  ): Omit<RequirementResult, 'requirement' | 'label'> {
    if (!run) return { status: 'pending', reason: `Not run on ${short(sha)} yet.`, action: 'run' };
    switch (run.status) {
      case 'queued':
        return { status: 'running', reason: 'Waiting for another run in this project to finish.' };
      case 'running':
        return { status: 'running', reason: `Running on ${short(sha)}.` };
      case 'passed':
        return {
          status: 'passed',
          reason: `Passed on ${short(sha)}${run.flaky ? ', on a rerun (flaky)' : ''}${run.rewrote.length ? `; it rewrote ${run.rewrote.join(', ')}` : ''}.`,
        };
      case 'failed': {
        const bad = run.commands.find((c) => c.status === 'failed');
        return {
          status: 'failed',
          reason: `${bad?.command ?? 'A check'} failed on ${short(sha)}.`,
          action: 'run',
        };
      }
      default:
        return {
          status: 'failed',
          reason:
            run.error ?? `The run ${run.status === 'timed_out' ? 'timed out' : 'stopped'} on ${short(sha)}.`,
          action: 'run',
        };
    }
  }

  /**
   * For phases with the checks requirement: start them when they haven't run on this commit, and send
   * a failure to the agent (twice at most per commit) before waiting for you.
   */
  async function drive(
    spaceId: string,
    requirement: RequirementResult | undefined,
    sha: string | undefined,
  ): Promise<void> {
    if (!requirement || !sha) return;
    if (requirement.status === 'pending' && requirement.action === 'run') {
      await start(spaceId).catch((e: unknown) => onError(e, 'starting local checks'));
      return;
    }
    if (requirement.status !== 'failed') return;
    const run = forSha(spaceId, sha);
    if (!run || run.status !== 'failed' || !deps.conversing(spaceId)) return;
    const key = `checks:${sha}`;
    const d = workflows.data(spaceId);
    if ((d.fixes[key] ?? 0) >= MAX_FIXES) return;
    workflows.patch(spaceId, (x) => {
      x.fixes[key] = (x.fixes[key] ?? 0) + 1;
    });
    const bad = run.commands.find((c) => c.status === 'failed');
    await deps.send(
      spaceId,
      `Strukt: local checks failed on ${short(sha)}: ${bad?.command ?? ''}\n\n${bad?.tail.slice(-2000) ?? ''}\n\nFix it and commit. The checks run again.`,
    );
  }

  return {
    run: (input: z.input<typeof RunChecksInput>) => start(RunChecksInput.parse(input).spaceId),

    /** Stops a run and everything its command started. */
    stop(input: z.input<typeof CheckRunIdInput>): CheckRun {
      const { runId } = CheckRunIdInput.parse(input);
      const r = row(runId);
      if (r.status === 'queued') {
        db.update(checkRuns)
          .set({ status: 'stopped', error: 'Stopped before it started.', endedAt: Date.now() })
          .where(eq(checkRuns.id, runId))
          .run();
        settle(runId);
      } else controllers.get(runId)?.abort();
      return row(runId);
    },

    list(input: z.input<typeof ListChecksInput>): CheckRun[] {
      const { spaceId, limit } = ListChecksInput.parse(input);
      spaces.get(spaceId);
      return db
        .select()
        .from(checkRuns)
        .where(eq(checkRuns.spaceId, spaceId))
        .orderBy(desc(checkRuns.createdAt))
        .limit(limit)
        .all();
    },

    get: (input: z.input<typeof CheckRunIdInput>) => row(CheckRunIdInput.parse(input).runId),
    forSha,
    start,
    finished,
    drive,
    /** Waits for every run in flight (tests, shutdown). */
    async idle(): Promise<void> {
      await Promise.all([...lanes.values()]);
    },
    stopAll(): void {
      for (const c of controllers.values()) c.abort();
    },
  };
}
export type ChecksService = ReturnType<typeof createChecks>;
