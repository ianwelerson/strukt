// Briefs that add themselves to the queue (Strukt's scheduled and triggered briefs, ADR 0067): on
// a schedule (every so many minutes, or a cron line in local time, from the core's schedule code),
// or when a tracker item is newly assigned to you. A schedule that came due several times while the
// Mac slept adds one brief. Nothing starts by itself beyond what the queue does.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { nextRun, parseCron, MIN_EVERY_MINUTES, type BriefSchedule } from '@strukt/core/queue/schedule';
import type { TriggerInput, TriggerView } from '../protocol';

/** `autoStart`: a newly assigned item joins the queue on its own. Off, it waits in Assigned to you. */
export type TriggerWhen = BriefSchedule | { kind: 'assigned'; autoStart?: boolean };

interface TriggerRow {
  id: string;
  title: string;
  project_id: string;
  instructions: string;
  when_json: string;
  workflow_id: string;
  agent: string;
  on_: number;
  next_at: number | null;
  last_added_at: number | null;
}

export function triggersTable(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS triggers (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT NOT NULL, instructions TEXT NOT NULL DEFAULT '',
    when_json TEXT NOT NULL, workflow_id TEXT NOT NULL, agent TEXT NOT NULL DEFAULT 'claude',
    on_ INTEGER NOT NULL DEFAULT 1, next_at INTEGER, last_added_at INTEGER, created_at INTEGER NOT NULL
  )`);
}

/** Checks a trigger's timing, in words the form can show. */
export function checkWhen(when: TriggerWhen): string | null {
  if (when.kind === 'every')
    return Number.isInteger(when.minutes) && when.minutes >= MIN_EVERY_MINUTES
      ? null
      : `Every needs ${MIN_EVERY_MINUTES} minutes or more.`;
  if (when.kind === 'cron') {
    try {
      parseCron(when.cron);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }
  if (when.kind === 'assigned' && when.autoStart !== undefined && typeof when.autoStart !== 'boolean')
    return 'Say whether assigned items start on their own.';
  return null;
}

export function whenText(when: TriggerWhen): string {
  if (when.kind === 'assigned')
    return when.autoStart
      ? 'When a tracker item is assigned to you'
      : 'Tells you when a tracker item is assigned to you';
  if (when.kind === 'cron') return `On ${when.cron}`;
  const m = when.minutes;
  if (m % 1440 === 0) return m === 1440 ? 'Every day' : `Every ${m / 1440} days`;
  if (m % 60 === 0) return m === 60 ? 'Every hour' : `Every ${m / 60} hours`;
  return `Every ${m} minutes`;
}

export function createTriggers(
  db: DatabaseSync,
  deps: {
    addBrief: (t: {
      title: string;
      projectId: string;
      instructions: string;
      workflowId: string;
      agent: string;
    }) => void;
    projectName: (id: string) => string;
    log: (m: string) => void;
  },
) {
  const rows = () =>
    db.prepare('SELECT * FROM triggers ORDER BY created_at').all() as unknown as TriggerRow[];
  const when = (r: TriggerRow) => JSON.parse(r.when_json) as TriggerWhen;
  const view = (r: TriggerRow): TriggerView => ({
    id: r.id,
    title: r.title,
    projectId: r.project_id,
    projectName: deps.projectName(r.project_id),
    instructions: r.instructions,
    when: when(r),
    whenText: whenText(when(r)),
    workflowId: r.workflow_id,
    on: Boolean(r.on_),
    nextAt: r.next_at,
    lastAddedAt: r.last_added_at,
  });

  return {
    list: () => rows().map(view),
    save(input: TriggerInput, now = Date.now()): string {
      const problem = checkWhen(input.when);
      if (problem) throw new Error(problem);
      if (!input.title.trim()) throw new Error('Give it a title.');
      const id = input.id ?? `t_${randomUUID().slice(0, 8)}`;
      const next = input.when.kind === 'assigned' ? null : nextRun(input.when, now);
      db.prepare(
        `INSERT INTO triggers (id, title, project_id, instructions, when_json, workflow_id, agent, on_, next_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, project_id = excluded.project_id,
           instructions = excluded.instructions, when_json = excluded.when_json, workflow_id = excluded.workflow_id,
           agent = excluded.agent, on_ = excluded.on_, next_at = excluded.next_at`,
      ).run(
        id,
        input.title.trim(),
        input.projectId,
        input.instructions,
        JSON.stringify(input.when),
        input.workflowId,
        input.agent,
        input.on ? 1 : 0,
        next,
        now,
      );
      return id;
    },
    remove(id: string) {
      db.prepare('DELETE FROM triggers WHERE id = ?').run(id);
    },
    /** Adds one brief for each schedule that is due, and sets its next time from now. */
    tick(now = Date.now()): number {
      let added = 0;
      for (const r of rows()) {
        const w = when(r);
        if (!r.on_ || w.kind === 'assigned' || r.next_at === null || r.next_at > now) continue;
        deps.addBrief({
          title: r.title,
          projectId: r.project_id,
          instructions: r.instructions,
          workflowId: r.workflow_id,
          agent: r.agent,
        });
        db.prepare('UPDATE triggers SET next_at = ?, last_added_at = ? WHERE id = ?').run(
          nextRun(w, now),
          now,
          r.id,
        );
        deps.log(`Added "${r.title}" to the queue (${whenText(w).toLowerCase()}).`);
        added++;
      }
      return added;
    },
    /** The "when assigned" triggers, for the tracker check. */
    onAssigned: () =>
      rows()
        .filter((r) => r.on_ && when(r).kind === 'assigned')
        .map((r) => ({ ...view(r), agent: r.agent })),
    markAdded(id: string, now = Date.now()) {
      db.prepare('UPDATE triggers SET last_added_at = ? WHERE id = ?').run(now, id);
    },
  };
}
