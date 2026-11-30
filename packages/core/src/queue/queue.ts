/**
 * The queue (Queued): briefs you write and tracker items, in your order. Dependencies decide
 * when an item may start and which branch it stacks on.
 */
export type DependencyPolicy = 'ready_for_review' | 'handed_off' | 'merged';

export interface QueueItem {
  id: string;
  /** A brief has no ticket; a tracker item has one. */
  kind: 'brief' | 'ticket';
  title: string;
  projectId: string;
  order: number;
  estimate?: number;
  dependsOn: { ref: string; when: DependencyPolicy }[];
  startOption: 'start' | 'set_up_and_wait';
  /** Starts no sooner than this (epoch ms): an approved day plan set it (D36.4). */
  notBefore?: number;
}

/** Where each queued item or space stands, as far as dependencies care. */
export type WorkState = 'queued' | 'working' | 'ready_for_review' | 'handed_off' | 'merged' | 'closed';

export interface WorkRef {
  state: WorkState;
  branch?: string;
  /** The space doing the work, when there is one (a stacked start branches from it). */
  spaceId?: string;
  /** Shown in "↳ after X". */
  label?: string;
}

const RANK: Record<WorkState, number> = {
  queued: 0,
  working: 1,
  ready_for_review: 2,
  handed_off: 3,
  merged: 4,
  closed: 4,
};
const NEEDED: Record<DependencyPolicy, number> = { ready_for_review: 2, handed_off: 3, merged: 4 };

export interface Readiness {
  ready: boolean;
  /** What the item still waits for, for the "↳ after X" label. */
  waitingOn: string[];
  /** The branch to stack on: the first dependency that isn't merged yet. */
  stackOn?: string;
  /** The space that branch belongs to. */
  stackOnSpace?: string;
}

export function readiness(item: QueueItem, refs: ReadonlyMap<string, WorkRef>): Readiness {
  const waitingOn: string[] = [];
  let stackOn: string | undefined;
  let stackOnSpace: string | undefined;
  for (const dep of item.dependsOn) {
    const ref = refs.get(dep.ref);
    // An unknown dependency (removed, or never assigned to you) doesn't block.
    if (!ref) continue;
    if (RANK[ref.state] < NEEDED[dep.when]) waitingOn.push(dep.ref);
    else if (ref.state !== 'merged' && ref.state !== 'closed' && !stackOn && ref.branch) {
      stackOn = ref.branch;
      stackOnSpace = ref.spaceId;
    }
  }
  return {
    ready: waitingOn.length === 0,
    waitingOn,
    ...(stackOn ? { stackOn } : {}),
    ...(stackOnSpace ? { stackOnSpace } : {}),
  };
}

/** Finds dependency cycles before they're saved, so the queue can never deadlock. */
export function findCycle(items: readonly QueueItem[]): string[] | undefined {
  const byId = new Map(items.map((i) => [i.id, i]));
  const visiting = new Set<string>();
  const done = new Set<string>();
  const stack: string[] = [];
  const visit = (id: string): string[] | undefined => {
    if (done.has(id)) return undefined;
    if (visiting.has(id)) return [...stack.slice(stack.indexOf(id)), id];
    visiting.add(id);
    stack.push(id);
    for (const d of byId.get(id)?.dependsOn ?? []) {
      if (!byId.has(d.ref)) continue;
      const c = visit(d.ref);
      if (c) return c;
    }
    stack.pop();
    visiting.delete(id);
    done.add(id);
    return undefined;
  };
  for (const i of items) {
    const c = visit(i.id);
    if (c) return c;
  }
  return undefined;
}

export type AdmitFn = (
  item: QueueItem,
) => { admit: true } | { admit: false; reason: string; projectFull?: boolean };

export interface NextPick {
  item?: QueueItem;
  stackOn?: string;
  stackOnSpace?: string;
  /** Why the first ready item can't start yet (memory, slots, cooldown), when nothing is picked. */
  heldBy?: string;
}

/**
 * The next item to start: the first in your order whose dependencies are met. Items waiting on
 * a dependency are skipped (and use no slot); the first ready one is offered to the admission check.
 * An item whose project is at its own limit is skipped too, so one busy project never holds up
 * another project's work. Any other refusal (memory, slots, cooldown) holds the whole line.
 * An item with a `notBefore` still ahead is skipped the same way: it keeps its place.
 */
export function pickNext(
  queue: readonly QueueItem[],
  refs: ReadonlyMap<string, WorkRef>,
  admit: AdmitFn,
  now: number = Date.now(),
): NextPick {
  const ordered = [...queue].sort((a, b) => a.order - b.order);
  let projectHeld: string | undefined;
  for (const item of ordered) {
    // Scheduled for later: skipped, keeping its place, and it holds nothing up.
    if (item.notBefore !== undefined && item.notBefore > now) continue;
    const r = readiness(item, refs);
    if (!r.ready) continue;
    const a = admit(item);
    if (!a.admit && a.projectFull) {
      projectHeld ??= a.reason;
      continue;
    }
    if (!a.admit) return { heldBy: a.reason };
    return {
      item,
      ...(r.stackOn ? { stackOn: r.stackOn } : {}),
      ...(r.stackOnSpace ? { stackOnSpace: r.stackOnSpace } : {}),
    };
  }
  return projectHeld ? { heldBy: projectHeld } : {};
}

/** Moves an item to a new position, renumbering the rest. */
export function reorder(queue: readonly QueueItem[], id: string, toIndex: number): QueueItem[] {
  const ordered = [...queue].sort((a, b) => a.order - b.order);
  const from = ordered.findIndex((i) => i.id === id);
  if (from < 0) return ordered;
  const [moved] = ordered.splice(from, 1);
  ordered.splice(Math.max(0, Math.min(toIndex, ordered.length)), 0, moved!);
  return ordered.map((i, order) => ({ ...i, order }));
}
