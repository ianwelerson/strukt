import { describe, expect, it } from 'vitest';
import { findCycle, pickNext, readiness, reorder, type QueueItem, type WorkRef } from '../src';

const item = (
  id: string,
  order: number,
  deps: QueueItem['dependsOn'] = [],
  extra: Partial<QueueItem> = {},
): QueueItem => ({
  id,
  kind: 'brief',
  title: id,
  projectId: 'web',
  order,
  dependsOn: deps,
  startOption: 'start',
  ...extra,
});
const refs = (entries: [string, WorkRef][]) => new Map(entries);
const yes = () => ({ admit: true as const });

describe('readiness', () => {
  it('waits until a dependency reaches its policy, then stacks on its branch', () => {
    const csv = item('csv', 0, [{ ref: 'rate-limit', when: 'ready_for_review' }]);
    expect(readiness(csv, refs([['rate-limit', { state: 'working', branch: 'hbr-14' }]]))).toEqual({
      ready: false,
      waitingOn: ['rate-limit'],
    });
    expect(readiness(csv, refs([['rate-limit', { state: 'ready_for_review', branch: 'hbr-14' }]]))).toEqual({
      ready: true,
      waitingOn: [],
      stackOn: 'hbr-14',
    });
  });

  it("doesn't stack on merged work, and stricter policies wait longer", () => {
    const a = item('a', 0, [{ ref: 'b', when: 'merged' }]);
    expect(readiness(a, refs([['b', { state: 'handed_off', branch: 'b' }]])).ready).toBe(false);
    expect(readiness(a, refs([['b', { state: 'merged', branch: 'b' }]]))).toEqual({
      ready: true,
      waitingOn: [],
    });
  });

  it("ignores dependencies it doesn't know about", () => {
    expect(readiness(item('a', 0, [{ ref: 'gone', when: 'merged' }]), refs([])).ready).toBe(true);
  });
});

describe('pickNext', () => {
  it('skips items still waiting and starts the first ready one, in your order', () => {
    const queue = [item('waits', 0, [{ ref: 'x', when: 'merged' }]), item('second', 1), item('third', 2)];
    expect(pickNext(queue, refs([['x', { state: 'working' }]]), yes).item?.id).toBe('second');
  });

  it('reports what holds the next item back', () => {
    const queue = [item('one', 0)];
    expect(pickNext(queue, refs([]), () => ({ admit: false, reason: 'Needs 45% free memory' }))).toEqual({
      heldBy: 'Needs 45% free memory',
    });
  });

  it('skips a project at its own limit and starts the next project’s item', () => {
    const queue = [item('web-1', 0), item('api-1', 1, [], { projectId: 'api' })];
    const full = (i: QueueItem) =>
      i.projectId === 'web'
        ? { admit: false as const, reason: 'This project runs at most 1 at once', projectFull: true }
        : { admit: true as const };
    expect(pickNext(queue, refs([]), full).item?.id).toBe('api-1');
    // Only full projects left: what holds them back is said.
    expect(pickNext([item('web-1', 0)], refs([]), full)).toEqual({
      heldBy: 'This project runs at most 1 at once',
    });
  });

  it('holds the whole line when memory or slots refuse, even after a full project', () => {
    const queue = [item('web-1', 0), item('api-1', 1, [], { projectId: 'api' })];
    const admit = (i: QueueItem) =>
      i.projectId === 'web'
        ? { admit: false as const, reason: 'This project runs at most 1 at once', projectFull: true }
        : { admit: false as const, reason: 'Memory is tight' };
    expect(pickNext(queue, refs([]), admit)).toEqual({ heldBy: 'Memory is tight' });
  });

  it('returns nothing when the queue is empty or everything waits', () => {
    expect(pickNext([], refs([]), yes)).toEqual({});
    expect(
      pickNext([item('a', 0, [{ ref: 'b', when: 'merged' }])], refs([['b', { state: 'queued' }]]), yes),
    ).toEqual({});
  });
});

describe('queue edits', () => {
  it('finds dependency cycles', () => {
    const q = [
      item('a', 0, [{ ref: 'b', when: 'merged' }]),
      item('b', 1, [{ ref: 'c', when: 'merged' }]),
      item('c', 2, [{ ref: 'a', when: 'merged' }]),
    ];
    expect(findCycle(q)).toEqual(['a', 'b', 'c', 'a']);
    expect(findCycle([item('a', 0, [{ ref: 'b', when: 'merged' }]), item('b', 1)])).toBeUndefined();
  });

  it('reorders and renumbers', () => {
    const q = [item('a', 0), item('b', 1), item('c', 2)];
    expect(reorder(q, 'c', 0).map((i) => `${i.id}${i.order}`)).toEqual(['c0', 'a1', 'b2']);
    expect(reorder(q, 'a', 99).map((i) => i.id)).toEqual(['b', 'c', 'a']);
  });
});
