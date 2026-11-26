/** Scheduled and triggered briefs (D34.3). */
import { eq, openDatabase, queueItems, workItems, type Database } from '@strukt/db';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addFromFlat, createCore, nextCron, nextRun, parseCron, updateFromFlat, type Core } from '../src';

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

describe('schedules', () => {
  it('reads cron lines with lists, ranges, steps and names', () => {
    const c = parseCron('*/15 9-17 * jan-mar mon,wed,fri');
    expect([...c.minute]).toEqual([0, 15, 30, 45]);
    expect([...c.hour]).toHaveLength(9);
    expect([...c.month]).toEqual([1, 2, 3]);
    expect([...c.dayOfWeek]).toEqual([1, 3, 5]);
    expect([...parseCron('0 0 * * 7').dayOfWeek]).toEqual([0]);
  });

  it('says what is wrong with a bad line', () => {
    expect(() => parseCron('0 9 * *')).toThrow(/five parts/);
    expect(() => parseCron('61 9 * * *')).toThrow(/minute/);
    expect(() => parseCron('0 9 * * 5-1')).toThrow(/backwards/);
  });

  it('finds the next matching minute in local time', () => {
    // Friday 20 November 2026, 10:30: weekdays at 9 next is Monday the 23rd.
    expect(nextCron('0 9 * * 1-5', at(2026, 11, 20, 10, 30))).toBe(at(2026, 11, 23, 9, 0));
    expect(nextCron('30 10 * * *', at(2026, 11, 20, 10, 30))).toBe(at(2026, 11, 21, 10, 30));
    expect(nextCron('0 0 1 1 *', at(2026, 11, 20))).toBe(at(2027, 1, 1));
    // Day of month or day of week, when both are given.
    expect(nextCron('0 8 1 * mon', at(2026, 11, 20))).toBe(at(2026, 11, 23, 8));
    expect(nextCron('0 0 31 2 *', at(2026, 1, 1))).toBeNull();
    // A day field starting with * restricts nothing on its own: Mondays on odd dates only.
    expect(nextCron('0 9 */2 * 1', at(2026, 11, 20))).toBe(at(2026, 11, 23, 9));
  });

  it('repeats every so many minutes, never under five', () => {
    expect(nextRun({ kind: 'every', minutes: 60 }, 0)).toBe(3_600_000);
    expect(nextRun({ kind: 'every', minutes: 1 }, 0)).toBe(300_000);
  });
});

let tmp: string;
let database: Database;
let core: Core;
let projectId: string;
let now: number;

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-triggers-'));
  database = openDatabase({ file: ':memory:' });
  core = createCore(database);
  projectId = core.projects.create({ repoPath: tmp, name: 'web' }).id;
  now = at(2026, 11, 23, 8, 0);
});
afterEach(async () => {
  await core?.shutdown();
  database?.close();
  await rm(tmp, { recursive: true, force: true });
});

const queued = () => core.queue.list({ status: ['queued'] });

describe('scheduled briefs', () => {
  it('adds its brief once when due, waits while the last one is still queued, and moves on', () => {
    const trigger = core.triggers.add(
      addFromFlat({
        title: 'Update dependencies',
        projectId,
        instructions: 'Bump minor versions.',
        everyMinutes: 60,
      }),
    );
    expect(trigger.nextRunAt).toBeGreaterThan(Date.now());
    // Not due yet.
    expect(core.triggers.tick(Date.now()).added).toEqual([]);
    const due = trigger.nextRunAt! + 1;
    const first = core.triggers.tick(due);
    expect(first.added).toHaveLength(1);
    const [item] = queued();
    expect(item).toMatchObject({ title: 'Update dependencies', instructions: 'Bump minor versions.' });
    expect(database.db.select().from(queueItems).where(eq(queueItems.id, item!.id)).get()?.triggerId).toBe(
      trigger.id,
    );
    expect(core.triggers.get(trigger.id)).toMatchObject({
      lastItemId: item!.id,
      lastSkipped: null,
      dayCount: 1,
    });
    // Due again while the first still waits: skipped, with why.
    const later = core.triggers.get(trigger.id).nextRunAt! + 1;
    expect(core.triggers.tick(later).skipped).toEqual([
      { triggerId: trigger.id, why: 'The last one it added still waits in the queue.' },
    ]);
    expect(queued()).toHaveLength(1);
  });

  it('keeps to the daily limit, stays quiet while off, and runs now on request', () => {
    // Every minute, so the next run falls on the same day as Run now and the daily limit applies.
    core.settings.set({ key: 'work.triggersPerDay', value: 1 });
    const trigger = core.triggers.add(addFromFlat({ title: 'Nightly', projectId, cron: '* * * * *' }));
    core.queue.remove({ itemId: core.triggers.runNow({ triggerId: trigger.id }).id });
    const due = core.triggers.get(trigger.id).nextRunAt! + 1;
    expect(core.triggers.tick(due).skipped[0]?.why).toMatch(/daily limit/);

    core.settings.set({ key: 'work.triggers', value: false });
    core.triggers.update(updateFromFlat({ triggerId: trigger.id, everyMinutes: 5 }, trigger));
    expect(core.triggers.tick(Date.now() + 3_600_000)).toEqual({ added: [], skipped: [] });
    // Back on: nothing that came due while off adds a brief at once.
    core.settings.set({ key: 'work.triggers', value: true });
    expect(core.triggers.tick(Date.now() + 3_600_000).added).toEqual([]);
  });

  it('turns off and on, and only one of every, cron or event goes', () => {
    const trigger = core.triggers.add(addFromFlat({ title: 'Tidy', projectId, everyMinutes: 30 }));
    const off = core.triggers.update(updateFromFlat({ triggerId: trigger.id, enabled: false }, trigger));
    expect(off).toMatchObject({ enabled: false, nextRunAt: null });
    expect(() => addFromFlat({ title: 'x', projectId, everyMinutes: 30, cron: '0 9 * * *' })).toThrow(
      /one of/,
    );
    expect(() => addFromFlat({ title: 'x', projectId })).toThrow(/Say when/);
    expect(() => core.triggers.add(addFromFlat({ title: 'x', projectId, cron: '0 25 * * *' }))).toThrow();
    expect(core.triggers.remove({ triggerId: trigger.id })).toEqual({ removed: true });
    expect(() => core.triggers.get(trigger.id)).toThrow(/no scheduled/);
  });
});

describe('triggered briefs', () => {
  const space = (title: string, project = projectId) =>
    core.spaces.create({ projectId: project, title, branch: title, base: 'main' });

  it('adds a brief per merged PR in its project, with why in the brief', () => {
    const trigger = core.triggers.add(
      addFromFlat({
        title: 'Write release notes',
        projectId,
        instructions: 'Summarize the change.',
        event: 'pr_merged',
      }),
    );
    // Events before the trigger existed never count.
    const before = space('old');
    database.events.append({
      type: 'pr.merged',
      subjectType: 'space',
      subjectId: before.id,
      data: { number: 1 },
    });
    core.triggers.update(updateFromFlat({ triggerId: trigger.id, event: 'pr_merged' }, trigger));

    const cart = space('cart');
    const other = core.projects.create({ repoPath: path.join(tmp, 'other'), name: 'other' });
    const elsewhere = space('api', other.id);
    database.events.append({
      type: 'pr.merged',
      subjectType: 'space',
      subjectId: cart.id,
      data: { number: 12 },
    });
    database.events.append({
      type: 'pr.merged',
      subjectType: 'space',
      subjectId: elsewhere.id,
      data: { number: 3 },
    });
    database.events.append({
      type: 'pr.closed',
      subjectType: 'space',
      subjectId: cart.id,
      data: { number: 13 },
    });
    const result = core.triggers.tick(now);
    expect(result.added).toHaveLength(1);
    const [item] = queued();
    expect(item!.title).toBe('Write release notes: PR #12 merged');
    expect(item!.instructions).toContain('Summarize the change.');
    expect(item!.instructions).toContain(`PR #12 was merged, in the space "cart" (${cart.id})`);
    // Read once: the next look adds nothing.
    expect(core.triggers.tick(now).added).toEqual([]);
  });

  it('collapses failing checks on one PR into one brief, and ignores passing ones', () => {
    core.triggers.add(addFromFlat({ title: 'Fix CI', projectId, event: 'pr_checks_failed' }));
    const s = space('ci');
    for (const [name, passed] of [
      ['lint', false],
      ['test', false],
      ['build', true],
    ] as const)
      database.events.append({
        type: 'ci.run_finished',
        subjectType: 'space',
        subjectId: s.id,
        data: { pr: 7, name, passed },
      });
    expect(core.triggers.tick(now).added).toHaveLength(1);
    expect(queued()[0]!.title).toBe('Fix CI: PR #7 check failed');
  });

  it('matches tracker items routed to its project, or any project when asked', () => {
    core.triggers.add(
      addFromFlat({ title: 'Triage', projectId, event: 'tracker_item_assigned', anyProject: true }),
    );
    database.db
      .insert(workItems)
      .values({
        id: 'linear:HBR-9',
        provider: 'linear',
        key: 'HBR-9',
        title: 'Broken totals',
        url: 'https://tracker.example/HBR-9',
        statusId: 's',
        statusName: 'Todo',
        statusType: 'todo',
        assigned: true,
        itemUpdatedAt: 0,
      } as never)
      .run();
    database.events.append({
      type: 'work.item_assigned',
      subjectType: 'work_item',
      subjectId: 'linear:HBR-9',
      data: { key: 'HBR-9' },
    });
    expect(core.triggers.tick(now).added).toHaveLength(1);
    expect(queued()[0]!.instructions).toContain('HBR-9 "Broken totals" was assigned to you');
  });
});
