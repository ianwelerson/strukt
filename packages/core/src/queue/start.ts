import { eq, queueItems, type Database, type QueueItem as QueueRow, type Space } from '@strukt/db';
import type { QueueService } from '../queue';
import type { SpacesService } from '../spaces';
import type { SpaceLifecycle } from '../spaces/lifecycle';
import { pickNext, type QueueItem, type WorkRef, type WorkState } from './queue';

/** The admission check the engine passes in (the governor's). */
export type QueueAdmit = (item: {
  projectId: string;
  estimate?: number;
}) => { admit: true } | { admit: false; reason: string; projectFull?: boolean };

export interface QueueStartResult {
  started?: { itemId: string; spaceId: string; title: string };
  heldBy?: string;
}

/** Where a queued item's space stands, for the items that depend on it. */
function stateOf(space: Space | undefined): WorkState {
  if (!space) return 'queued';
  switch (space.status) {
    case 'in_review':
      return 'ready_for_review';
    case 'done':
      return 'merged';
    case 'archived':
      return 'closed';
    default:
      return 'working';
  }
}

/**
 * Starts queued work for the engine: the first item in your order whose dependencies are met,
 * when the admission check lets it through. It starts as a normal space with its brief as the
 * first prompt. An item that can't start (its project is gone, its branch is taken) moves back
 * to Todo with the reason, so it never blocks the queue.
 */
export function createQueueStarter(deps: {
  database: Database;
  queue: QueueService;
  spaces: SpacesService;
  lifecycle: SpaceLifecycle;
}) {
  const { database } = deps;
  const { db } = database;

  return async function startQueued(admit: QueueAdmit): Promise<QueueStartResult> {
    const rows = deps.queue.list({ status: ['queued', 'started'] });
    const queued = rows.filter((r) => r.status === 'queued');
    if (!queued.length) return {};
    const spaceOf = new Map<string, Space>();
    for (const r of rows) {
      if (!r.spaceId) continue;
      try {
        spaceOf.set(r.id, deps.spaces.get(r.spaceId));
      } catch {
        // The space was removed; the item counts as closed.
      }
    }
    const refs = new Map<string, WorkRef>(
      rows.map((r) => {
        const s = spaceOf.get(r.id);
        return [r.id, { state: r.spaceId && !s ? 'closed' : stateOf(s), ...(s ? { branch: s.branch } : {}) }];
      }),
    );
    const items: QueueItem[] = queued.map((r: QueueRow) => ({
      id: r.id,
      kind: r.kind === 'brief' ? 'brief' : 'ticket',
      title: r.title,
      projectId: r.projectId,
      order: r.position,
      dependsOn: r.dependsOn.map((d) => ({ ref: d.itemId, when: d.policy })),
      startOption: r.startOption,
    }));
    const pick = pickNext(items, refs, (item) => admit({ projectId: item.projectId }));
    if (!pick.item) return pick.heldBy ? { heldBy: pick.heldBy } : {};
    const row = queued.find((r) => r.id === pick.item!.id)!;
    // Stack on the first dependency that isn't merged yet.
    const under = row.dependsOn
      .map((d) => spaceOf.get(d.itemId))
      .find((s) => s && s.branch === pick.stackOn && s.status !== 'archived');
    try {
      const space = await deps.lifecycle.start(
        {
          projectId: row.projectId,
          title: row.title,
          ...(row.environmentId ? { environmentId: row.environmentId } : {}),
          ...(under ? { stackedOn: under.id } : {}),
          start: row.startOption,
          ...(row.instructions.trim() ? { brief: row.instructions } : {}),
        },
        { queueItemId: row.id },
      );
      database.transaction(() => {
        db.update(queueItems)
          .set({ status: 'started', spaceId: space.id, updatedAt: Date.now() })
          .where(eq(queueItems.id, row.id))
          .run();
        database.events.append({
          type: 'queue.item_started',
          subjectType: 'queue_item',
          subjectId: row.id,
          data: { spaceId: space.id, title: row.title, projectId: row.projectId },
        });
      });
      return { started: { itemId: row.id, spaceId: space.id, title: row.title } };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      database.transaction(() => {
        db.update(queueItems)
          .set({ status: 'todo', updatedAt: Date.now() })
          .where(eq(queueItems.id, row.id))
          .run();
        database.events.append({
          type: 'queue.item_failed',
          subjectType: 'queue_item',
          subjectId: row.id,
          data: { title: row.title, message },
        });
      });
      return { heldBy: `${row.title} couldn't start: ${message}` };
    }
  };
}
