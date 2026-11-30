import { describe, expect, it } from 'vitest';
import { createMacCalendarBridge, createMenuBarNext, joinable, menuBarTitle, nextThing } from './today';

describe('Join', () => {
  it.each([
    ['https://meet.google.com/abc-defg-hij', true],
    ['https://acme.zoom.us/j/1', true],
    ['zoommtg://zoom.us/join?confno=1', true],
    ['msteams://teams.microsoft.com/l/meetup-join/x', true],
    ['http://meet.google.com/abc', false],
    ['https://evil.example/zoom.us', false],
    ['javascript:alert(1)', false],
    ['file:///Applications/Calculator.app', false],
    ['vscode://some.extension/run', false],
    ['ssh://host', false],
    ['', false],
  ])('%s opens: %s', (url, ok) => {
    expect(Boolean(joinable(url))).toBe(ok);
  });
});

describe('the menu bar', () => {
  it('names the next thing within 90 minutes', () => {
    expect(menuBarTitle({ title: 'Standup', at: 12 * 60_000 }, 0)).toBe('Standup in 12 min');
    expect(menuBarTitle({ title: 'Standup', at: 0 }, 0)).toBe('Standup now');
    expect(menuBarTitle({ title: 'Later', at: 120 * 60_000 }, 0)).toBe('');
    expect(menuBarTitle(null, 0)).toBe('');
    expect(menuBarTitle({ title: 'A very long meeting name that goes on and on', at: 60_000 }, 0)).toBe(
      'A very long meeting name th… in 1 min',
    );
  });

  it('picks the sooner of the next meeting and an approved plan entry', () => {
    const view = {
      next: { title: 'Planning', start: 3_600_000 },
      plan: { status: 'approved', entries: [{ title: 'Review ENG-1', at: 600_000, kind: 'attend' }] },
    };
    expect(nextThing(view, 0)).toEqual({ title: 'Review ENG-1', at: 600_000 });
    expect(nextThing({ ...view, plan: { ...view.plan, status: 'proposed' } }, 0)).toEqual({
      title: 'Planning',
      at: 3_600_000,
    });
  });

  it('holds one timer over a simulated day, and none while off', async () => {
    let now = Date.parse('2026-12-01T13:00:00Z');
    let on = true;
    const timers: { fn: () => void; at: number }[] = [];
    const titles: string[] = [];
    const bar = createMenuBarNext({
      enabled: () => on,
      read: async () => ({ next: { title: 'Standup', start: Date.parse('2026-12-01T14:30:00Z') } }),
      setTitle: (t) => void titles.push(t),
      now: () => now,
      setTimer: (fn, ms) => {
        const t = { fn, at: now + ms };
        timers.push(t);
        return t;
      },
      clearTimer: (t) => void timers.splice(timers.indexOf(t as never), 1),
    });
    bar.poke();
    await new Promise((r) => setImmediate(r));
    let most = 0;
    for (let i = 0; i < 24 * 60; i++) {
      const t = timers.shift();
      if (!t) break;
      now = t.at;
      t.fn();
      await new Promise((r) => setImmediate(r));
      most = Math.max(most, timers.length);
    }
    expect(most).toBe(1);
    expect(titles).toContain('Standup in 30 min');
    on = false;
    bar.poke();
    await new Promise((r) => setImmediate(r));
    expect(bar.timers()).toBe(0);
  });
});

describe('the calendars on this Mac', () => {
  const addon = (auth: 'authorized' | 'denied' | 'not_determined') => ({
    authorization: () => auth,
    requestAccess: async () => true,
    calendars: () => [{ id: 'c1', title: 'Work' }],
    events: (from: number) => [
      { id: 'e1', calendarId: 'c1', start: from + 1000, end: from + 2000, allDay: false, title: 'Sync' },
    ],
  });

  it('reads and hands over only while a Mac calendar is connected and allowed', async () => {
    const pushed: unknown[] = [];
    const none = createMacCalendarBridge({
      addon: addon('authorized'),
      sources: async () => [],
      push: async (i) => void pushed.push(i),
    });
    expect((await none.sync()).state).toBe('not_connected');
    expect(pushed).toEqual([]);
    const ok = createMacCalendarBridge({
      addon: addon('authorized'),
      sources: async () => [{ kind: 'eventkit', calendars: [], enabled: true }],
      push: async (i) => void pushed.push(i),
    });
    expect(await ok.sync()).toEqual({ pushed: 1, state: 'authorized' });
    const denied = createMacCalendarBridge({
      addon: addon('denied'),
      sources: async () => [{ kind: 'eventkit', calendars: [], enabled: true }],
      push: async (i) => void pushed.push(i),
    });
    expect((await denied.sync()).state).toBe('denied');
    expect(pushed.at(-1)).toEqual({ events: [], denied: 'denied' });
  });

  it('asks only when you turn it on, and holds one timer while on', async () => {
    let asked = 0;
    const a = { ...addon('not_determined'), requestAccess: async () => ((asked += 1), true) };
    const intervals: unknown[] = [];
    const b = createMacCalendarBridge({
      addon: a,
      sources: async () => null,
      push: async () => undefined,
      setInterval: (fn) => (intervals.push(fn), fn),
      clearInterval: (t) => void intervals.splice(intervals.indexOf(t), 1),
    });
    b.start();
    b.start();
    expect(asked).toBe(0);
    expect(b.timers()).toBe(1);
    expect(intervals).toHaveLength(1);
    await b.requestAccess();
    expect(asked).toBe(1);
    b.stop();
    expect(b.timers()).toBe(0);
  });
});
