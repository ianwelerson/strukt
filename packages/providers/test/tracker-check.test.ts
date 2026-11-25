import { describe, expect, it } from 'vitest';
import { createFakeTracker, type FakeTrackerItem } from '../src/fake-tracker';
import { checkTracker, TRACKER_CHECK_WRITES } from '../src/tracker-check';

const ITEMS: FakeTrackerItem[] = [
  {
    key: 'HBR-12',
    title: 'Rate limit the export',
    status: 'st-todo',
    priority: { level: 'medium', name: 'Medium' },
    comments: [{ author: 'Sam Rivera', body: 'Keep it small.' }],
  },
];

describe('checkTracker, the contract run from inside the engine', () => {
  it('passes every step on a tracker that meets the contract, and puts everything back', async () => {
    const tracker = createFakeTracker({ items: ITEMS });
    const before = await tracker.getItem('HBR-12');
    const result = await checkTracker(tracker, 'HBR-12', { now: () => 1 });
    expect(result.steps.filter((s) => s.status !== 'passed')).toEqual([]);
    expect(result.steps).toHaveLength(11);
    expect(result.passed).toBe(true);
    expect(result.undone.every((u) => u.ok)).toBe(true);
    const after = await tracker.getItem('HBR-12');
    expect(after).toMatchObject({
      title: before.title,
      status: before.status,
      priority: before.priority,
      assignee: before.assignee,
    });
    // The comment it added is gone again, and only yours was ever set as assignee.
    expect(after.comments.map((c) => c.body)).toEqual(['Keep it small.']);
    expect(tracker.calls.filter((c) => c.startsWith('setAssignee')).every((c) => !c.includes('u-sam'))).toBe(
      true,
    );
  });

  it('fails a step whose change does not read back, and still puts back the rest', async () => {
    const tracker = createFakeTracker({ items: ITEMS, ignoreMoves: true });
    const result = await checkTracker(tracker, 'HBR-12');
    expect(result.passed).toBe(false);
    expect(result.steps.find((s) => s.name.startsWith('Moves a status'))).toMatchObject({
      status: 'failed',
      detail: "HBR-12 didn't move to In Progress.",
    });
    expect((await tracker.getItem('HBR-12')).title).toBe('Rate limit the export');
  });

  it('skips the field changes a tracker cannot make', async () => {
    const result = await checkTracker(createFakeTracker({ items: ITEMS, noFieldEdits: true }), 'HBR-12');
    expect(result.steps.filter((s) => s.status === 'skipped').map((s) => s.name)).toEqual([
      'Changes a priority so that reading it back shows it, and clears it',
      'Renames an item so that reading it back shows the new title',
      'Lists who can take an item, assigns it and refuses someone unknown',
    ]);
    expect(result.passed).toBe(true);
  });

  it('only reads in a read-only run, and changes nothing', async () => {
    const tracker = createFakeTracker({ items: ITEMS });
    const result = await checkTracker(tracker, 'HBR-12', { readOnly: true });
    expect(result.steps.filter((s) => s.status === 'skipped').map((s) => s.name)).toEqual([
      ...TRACKER_CHECK_WRITES,
    ]);
    expect(result.steps.filter((s) => s.status === 'passed')).toHaveLength(6);
    expect(result).toMatchObject({ passed: true, undone: [] });
    const writes = /^(setStatus|comment|deleteComment|setPriority|setTitle|setAssignee)\b/;
    expect(tracker.calls.filter((c) => writes.test(c))).toEqual([]);
  });

  it('fails when the issue set aside is not assigned to you', async () => {
    const result = await checkTracker(
      createFakeTracker({ items: [{ ...ITEMS[0]!, unassigned: true }] }),
      'HBR-12',
    );
    expect(result.steps[1]).toMatchObject({
      status: 'failed',
      detail: expect.stringContaining("HBR-12 isn't among"),
    });
  });
});
