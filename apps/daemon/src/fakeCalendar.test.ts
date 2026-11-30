import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { demoCalendar, demoCalendarFromEnv, fakeCalendarFromEnv, soakCalendar } from './fakeCalendar';

const source = {
  id: 'cal_1',
  kind: 'ics' as const,
  name: 'Soak',
  enabled: true,
  host: 'calendar.soak.test',
  calendars: [],
  lastSyncAt: null,
  lastError: null,
  notes: [],
};

describe('the soak calendar', () => {
  it('only on the fake agent', () => {
    expect(fakeCalendarFromEnv({ STRUKT_FAKE_CALENDAR: '1' }, '/tmp')).toBeUndefined();
    expect(fakeCalendarFromEnv({ STRUKT_FAKE_CALENDAR: '1', STRUKT_FAKE_AGENT: '1' }, '/tmp')).toBeDefined();
  });

  it('has a meeting every 20 min through the real reader, and fails on cue', async () => {
    const home = mkdtempSync(join(tmpdir(), 'soak-cal-'));
    const make = fakeCalendarFromEnv({ STRUKT_FAKE_CALENDAR: '1', STRUKT_FAKE_AGENT: '1' }, home)!;
    const p = make(source, async () => 'https://calendar.soak.test/soak.ics');
    const now = Date.now();
    const { events } = await p.listEvents({ from: now, to: now + 3_600_000 });
    expect(events.length).toBeGreaterThanOrEqual(3);
    expect(
      events
        .filter((e) => e.title.startsWith('Soak'))
        .every((e) => e.joinUrl === 'https://meet.google.com/soak-soak-soak'),
    ).toBe(true);
    writeFileSync(join(home, 'fake-calendar-down'), '');
    await expect(p.listEvents({ from: now, to: now + 3_600_000 })).rejects.toThrow('503');
    rmSync(join(home, 'fake-calendar-down'));
    writeFileSync(join(home, 'fake-calendar-huge'), '');
    await expect(p.listEvents({ from: now, to: now + 3_600_000 })).rejects.toThrow('5 MB');
    rmSync(home, { recursive: true, force: true });
  });

  it('changes every 10 minutes', () => {
    const t = Date.parse('2026-12-01T12:00:00Z');
    expect(soakCalendar(t)).not.toBe(soakCalendar(t + 600_000));
    expect(soakCalendar(t)).toBe(soakCalendar(t + 1000));
  });
});

describe('the demo calendar', () => {
  it('is a normal day today and tomorrow, only in demo mode', () => {
    const text = demoCalendar(Date.now());
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(8);
    expect(text).toContain('SUMMARY:Waitlist launch review (HBR-30)');
    expect(demoCalendarFromEnv({})).toBeUndefined();
    expect(demoCalendarFromEnv({ STRUKT_DEMO: '1' })).toBeTypeOf('function');
  });
});
