import { events, openDatabase, type Database } from '@strukt/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apportion, createCore, hoursText, MINUTE, type Core } from '../src';

let database: Database;
let core: Core;
let a: string;
let b: string;
const day = new Date(2026, 10, 4, 0, 0, 0).getTime();
const at = (h: number, m = 0) => day + h * 60 * MINUTE + m * MINUTE;

/** You at the Mac from `from` to `to`, one beat a minute, looking at `spaceId` (or elsewhere). */
function present(from: number, to: number, spaceId: string | null, focused = true) {
  for (let t = from; t < to; t += MINUTE)
    core.time.beat({ idleMs: 10_000, focused, ...(spaceId ? { spaceId } : {}) }, t);
}
function turn(spaceId: string, from: number, to: number) {
  core.calls.start({ kind: 'turn', service: 'claude', name: 'turn', spaceId, at: from }).end({
    outcome: 'ok',
    at: to,
  });
}

beforeEach(() => {
  database = openDatabase({ file: ':memory:' });
  core = createCore(database);
  const project = core.projects.create({ repoPath: '/tmp/x', name: 'web' });
  const space = (title: string, branch: string) =>
    core.spaces.create({ projectId: project.id, title, branch, base: 'main' }).id;
  a = space('Yearly price', 'a');
  b = space('Waitlist limits', 'b');
  core.spaces.linkTicket({ spaceId: a, ticket: 'HBR-12' });
});
afterEach(async () => {
  await core.shutdown();
  database.close();
});

describe('time sheet', () => {
  it("sums a day's items to your working day, with short breaks counted", () => {
    present(at(9), at(10), a); // an hour in space A
    present(at(10, 10), at(11), null, false); // a 10 minute break, then in another app
    turn(a, at(10, 10), at(10, 40)); // …while A's agent works
    turn(b, at(10, 20), at(11)); // …and B's
    present(at(13), at(14), b); // after a long lunch, in B
    core.time.beat({ idleMs: 20 * MINUTE }, at(15)); // away: not counted

    const t = core.time.day({ day: at(12) });
    // 60 + 10 (short break) + 50 + 60 minutes; the lunch break is too long to count.
    expect(t.workingMinutes).toBe(180);
    expect(t.items.reduce((n, i) => n + i.minutes, 0)).toBe(t.workingMinutes);
    expect(t.start).toBe(at(9));
    expect(t.end).toBe(at(14));
    const itemA = t.items.find((i) => i.spaceId === a)!;
    const itemB = t.items.find((i) => i.spaceId === b)!;
    // A: 60 focused + 10 break after it + 10 alone + 20 shared half = 90; B: 20 half + 20 alone + 60 = 90.
    expect(itemA.minutes).toBe(90);
    expect(itemB.minutes).toBe(90);
    expect(itemA).toMatchObject({ ticket: 'HBR-12', agentMinutes: 30, turns: 1 });
    expect(itemA.description).toBe('HBR-12 Yearly price, 1 AI turn (30m)');
    expect(t.text.split('\n')[0]).toBe('2026-11-04  3h');
    expect(t.text).toContain('1h 30m  HBR-12 Yearly price');
  });

  it('fits the same day into a fixed working day', () => {
    present(at(9), at(10), a);
    present(at(10), at(10, 30), null, false);
    core.settings.set({ key: 'time.workingDay', value: 'fixed' });
    core.settings.set({ key: 'time.hours', value: 8 });
    const t = core.time.day({ day: at(12) });
    expect(t.workingMinutes).toBe(480);
    expect(t.items.reduce((n, i) => n + i.minutes, 0)).toBe(480);
    expect(t.items.map((i) => [i.title, i.minutes])).toEqual([
      ['Yearly price', 320],
      ['Other work at the Mac', 160],
    ]);
    // A day you weren't at the Mac stays empty.
    expect(core.time.day({ day: at(-12) }).workingMinutes).toBe(0);
  });

  it('adds up days by project', () => {
    present(at(9), at(9, 30), a);
    present(at(33), at(33, 45), b);
    const r = core.time.range({ days: 7 }, at(34));
    expect(r.workingMinutes).toBe(75);
    expect(r.byProject).toEqual([expect.objectContaining({ minutes: 75 })]);
    expect(r.byDay.at(-1)).toMatchObject({ minutes: 45 });
  });

  it('adds up focus by day, from the minutes each focus block recorded', () => {
    const ended = (when: number, minutes: unknown) =>
      database.db
        .insert(events)
        .values({ at: when, type: 'focus.ended', data: { minutes } as never })
        .run();
    ended(at(10), 50);
    ended(at(34), 25);
    ended(at(35), 'x');
    const r = core.time.range({ days: 7 }, at(36));
    expect(r.focusMinutes).toBe(75);
    expect(r.byDay.at(-2)).toMatchObject({ focusMinutes: 50 });
    expect(r.byDay.at(-1)).toMatchObject({ focusMinutes: 25 });
  });

  it('splits minutes exactly and writes hours plainly', () => {
    expect(apportion(10, [1, 1, 1])).toEqual([4, 3, 3]);
    expect(apportion(0, [1])).toEqual([0]);
    expect(hoursText(135)).toBe('2h 15m');
    expect(hoursText(45)).toBe('45m');
    expect(hoursText(120)).toBe('2h');
  });
});
