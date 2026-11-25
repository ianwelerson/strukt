import { and, events, gte, inArray, sql, type Database, type EventRow } from '@strukt/db';
import { z } from 'zod';

export const RunsInput = z
  .object({
    spaceId: z.string().min(1).max(64).optional(),
    /** Only runs that started in the last this many days. */
    days: z.number().int().min(1).max(90).default(30),
  })
  .default({ days: 30 });

export type RunKind = 'setup' | 'checks' | 'ci';

export interface Run {
  id: string;
  kind: RunKind;
  spaceId: string | null;
  startedAt: number;
  endedAt: number | null;
  outcome: 'running' | 'passed' | 'failed';
  /** In a few words: "Set up a new space", "pnpm test, pnpm lint". */
  summary: string;
  /** What happened, in order. */
  steps: { at: number; text: string }[];
}

const STEP_TEXT: Record<string, string> = {
  base: 'Picked the base branch',
  worktree: 'Made the folder and branch',
  dependencies: 'Brought in dependencies',
  files: 'Copied your files',
  notes: 'Brought back its notes',
  setup: 'Ran the setup command',
  ready: 'Ready',
};

const RUN_EVENTS = [
  'space.status_changed',
  'space.setup_step',
  'space.ready',
  'space.checks_recorded',
  'ci.run_started',
  'ci.run_finished',
];

/**
 * Setup, local checks and CI runs, read back from the event log. CI runs appear once a code
 * host provider records `ci.run_started` and `ci.run_finished` events.
 */
export function createRuns(database: Database) {
  const { db } = database;
  return {
    list(input: z.input<typeof RunsInput> = {}, now = Date.now()): Run[] {
      const { spaceId, days } = RunsInput.parse(input);
      const rows: EventRow[] = db
        .select()
        .from(events)
        .where(
          and(
            gte(events.at, now - days * 24 * 60 * 60_000),
            inArray(events.type, RUN_EVENTS),
            spaceId ? sql`${events.subjectId} = ${spaceId}` : undefined,
          ),
        )
        .orderBy(events.seq)
        .limit(20_000)
        .all();
      const runs: Run[] = [];
      const setup = new Map<string, Run>();
      const ci = new Map<string, Run>();
      for (const e of rows) {
        const d = e.data as Record<string, unknown>;
        const sid = e.subjectId;
        if (e.type === 'space.status_changed' && sid && d.to === 'setting_up') {
          const run: Run = {
            id: `setup-${e.seq}`,
            kind: 'setup',
            spaceId: sid,
            startedAt: e.at,
            endedAt: null,
            outcome: 'running',
            summary:
              d.from === 'archived'
                ? 'Restore an archived space'
                : d.from === 'blocked'
                  ? 'Set up again after a failure'
                  : 'Set up a new space',
            steps: [],
          };
          setup.set(sid, run);
          runs.push(run);
        } else if (e.type === 'space.setup_step' && sid) {
          const step = String(d.step ?? '');
          setup.get(sid)?.steps.push({
            at: e.at,
            text: `${STEP_TEXT[step] ?? step}${d.detail ? `: ${String(d.detail)}` : ''}`,
          });
        } else if (e.type === 'space.ready' && sid) {
          const run = setup.get(sid);
          if (run) Object.assign(run, { endedAt: e.at, outcome: 'passed' });
          setup.delete(sid);
        } else if (e.type === 'space.status_changed' && sid && d.to === 'blocked') {
          const run = setup.get(sid);
          if (run) {
            Object.assign(run, { endedAt: e.at, outcome: 'failed' });
            run.steps.push({ at: e.at, text: 'Setup failed' });
          }
          setup.delete(sid);
        } else if (e.type === 'space.checks_recorded') {
          runs.push({
            id: `checks-${e.seq}`,
            kind: 'checks',
            spaceId: sid,
            startedAt: e.at,
            endedAt: e.at,
            outcome: d.passed === true ? 'passed' : 'failed',
            summary: String(d.summary || 'Local checks'),
            steps: [{ at: e.at, text: `On ${String(d.sha ?? '').slice(0, 7)}` }],
          });
        } else if (e.type === 'ci.run_started') {
          const run: Run = {
            id: `ci-${String(d.runId ?? e.seq)}`,
            kind: 'ci',
            spaceId: sid,
            startedAt: e.at,
            endedAt: null,
            outcome: 'running',
            summary: String(d.name ?? 'CI'),
            steps: [],
          };
          ci.set(String(d.runId ?? e.seq), run);
          runs.push(run);
        } else if (e.type === 'ci.run_finished') {
          const run = ci.get(String(d.runId ?? ''));
          if (run) Object.assign(run, { endedAt: e.at, outcome: d.passed === true ? 'passed' : 'failed' });
        }
      }
      return runs.reverse().sort((a, b) => b.startedAt - a.startedAt);
    },
  };
}
export type RunsService = ReturnType<typeof createRuns>;
