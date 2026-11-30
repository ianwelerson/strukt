import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { expand, parseIcs } from '../src';
import { parseDuration, parseLine, parseRule, unfold } from '../src/ics';
import { instantOf } from '../src/zone';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const NY = 'America/New_York';
const range = (from: string, to: string) => ({ from: Date.parse(from), to: Date.parse(to) });
const cal = (...events: string[]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    ...events.flatMap((e) => ['BEGIN:VEVENT', e.trim(), 'END:VEVENT']),
    'END:VCALENDAR',
  ].join('\r\n');
const run = (
  text: string,
  r = range('2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z'),
  zone = NY,
  me?: string[],
) => expand(parseIcs(text).events, r, { sourceId: 'cal_1', zone, ...(me ? { me } : {}) });

describe('lines', () => {
  it('unfolds continued lines and CRLF', () => {
    expect(unfold('SUMMARY:Long\r\n  title\r\n\t goes on\r\nUID:1')).toEqual([
      'SUMMARY:Long title goes on',
      'UID:1',
    ]);
  });
  it('splits params with quoted colons and commas', () => {
    expect(parseLine('ATTENDEE;CN="Doe, Jane";X="a:b":mailto:j@x.com')).toEqual({
      name: 'ATTENDEE',
      params: { CN: 'Doe, Jane', X: 'a:b' },
      value: 'mailto:j@x.com',
    });
    expect(parseLine('NOCOLON')).toBeUndefined();
    expect(parseLine('X;P="unclosed:value')).toBeUndefined();
  });
  it('reads durations', () => {
    expect(parseDuration('PT1H30M')).toBe(5_400_000);
    expect(parseDuration('P1DT2H')).toBe(93_600_000);
    expect(parseDuration('P2W')).toBe(14 * 86_400_000);
    expect(parseDuration('-PT15M')).toBe(-900_000);
    expect(parseDuration('P1H')).toBeUndefined();
    expect(parseDuration('garbage')).toBeUndefined();
  });
  it('reads rules and notes what it skips', () => {
    const r = parseRule('FREQ=MONTHLY;BYDAY=-1FR,2MO;INTERVAL=2;BYSETPOS=1')!;
    expect(r.freq).toBe('MONTHLY');
    expect(r.interval).toBe(2);
    expect(r.byDay).toEqual([
      { weekday: 5, ordinal: -1 },
      { weekday: 1, ordinal: 2 },
    ]);
    expect(r.unsupported).toEqual(['BYSETPOS']);
  });
});

describe('the fixture calendar', () => {
  const r = range('2026-10-25T00:00:00Z', '2026-11-20T00:00:00Z');
  const { events } = run(fixture('weekly-dst.ics'), r, NY, ['me@example.com']);
  const standups = events.filter((e) => e.seriesUid === 'standup-1');

  it('keeps 09:00 local across the DST change, skips EXDATE, applies the override', () => {
    expect(standups.map((e) => new Date(e.start).toISOString())).toEqual([
      '2026-10-26T13:00:00.000Z',
      '2026-10-30T14:00:00.000Z', // moved to 10:00 EDT
      '2026-11-02T14:00:00.000Z', // EST now, still 09:00 local
      '2026-11-04T14:00:00.000Z',
      '2026-11-06T14:00:00.000Z',
      '2026-11-09T14:00:00.000Z',
      '2026-11-11T14:00:00.000Z',
    ]);
    expect(standups.find((e) => e.title === 'Standup (moved)')?.uid).toBe(
      `standup-1@${Date.parse('2026-10-30T13:00:00Z')}`,
    );
    expect(standups[0]!.end - standups[0]!.start).toBe(15 * 60_000);
    expect(standups[0]!.joinUrl).toBe('https://meet.google.com/abc-defg-hij');
    expect(standups[0]!.attendeeCount).toBe(2);
    expect(standups[0]!.myResponse).toBe('accepted');
  });

  it('reads all-day, free, declined, cancelled, floating and zero-length events', () => {
    const by = (uid: string) => events.find((e) => e.uid === uid)!;
    expect(by('offsite')).toMatchObject({ allDay: true, busy: false });
    expect(by('offsite').start).toBe(instantOf({ y: 2026, m: 11, d: 2, h: 0, mi: 0, s: 0 }, NY));
    expect(by('offsite').end).toBe(instantOf({ y: 2026, m: 11, d: 4, h: 0, mi: 0, s: 0 }, NY));
    expect(by('planning')).toMatchObject({
      title: 'Planning, Q1',
      myResponse: 'declined',
      joinUrl: 'https://acme.zoom.us/j/123456?pwd=x',
    });
    expect(by('planning').end - by('planning').start).toBe(3_600_000);
    expect(by('cancelled').cancelled).toBe(true);
    expect(by('floating').start).toBe(Date.parse('2026-11-04T17:00:00Z'));
    expect(by('zero').end).toBe(by('zero').start);
  });

  it('skips alarms nested in an event', () => {
    expect(events.some((e) => e.title === 'Reminder')).toBe(false);
  });
});

describe('recurrence', () => {
  it('UNTIL ends a daily series', () => {
    const { events } = run(
      cal(
        'UID:d\nDTSTART:20260105T150000Z\nDTEND:20260105T153000Z\nRRULE:FREQ=DAILY;UNTIL=20260109T150000Z'.replace(
          /\n/g,
          '\r\n',
        ),
      ),
    );
    expect(events).toHaveLength(5);
  });
  it('monthly by ordinal weekday: the last Friday and the second Monday', () => {
    const { events } = run(
      cal('UID:m\r\nDTSTART;TZID=Europe/Berlin:20260109T100000\r\nRRULE:FREQ=MONTHLY;BYDAY=-1FR;COUNT=3'),
      undefined,
      'Europe/Berlin',
    );
    expect(events.map((e) => new Date(e.start).toISOString().slice(0, 10))).toEqual([
      '2026-01-30',
      '2026-02-27',
      '2026-03-27',
    ]);
  });
  it('monthly on the 31st skips short months, BYMONTHDAY=-1 is the last day', () => {
    const a = run(cal('UID:a\r\nDTSTART:20260131T120000Z\r\nRRULE:FREQ=MONTHLY;COUNT=3'), undefined, 'UTC');
    expect(a.events.map((e) => new Date(e.start).toISOString().slice(0, 10))).toEqual([
      '2026-01-31',
      '2026-03-31',
      '2026-05-31',
    ]);
    const b = run(
      cal('UID:b\r\nDTSTART:20260131T120000Z\r\nRRULE:FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3'),
      undefined,
      'UTC',
    );
    expect(b.events.map((e) => new Date(e.start).toISOString().slice(0, 10))).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ]);
  });
  it('yearly and every second week', () => {
    const y = run(
      cal('UID:y\r\nDTSTART;VALUE=DATE:20200229\r\nRRULE:FREQ=YEARLY'),
      range('2020-01-01T00:00:00Z', '2029-01-01T00:00:00Z'),
      'UTC',
    );
    expect(y.events.map((e) => new Date(e.start).getUTCFullYear())).toEqual([2020, 2024, 2028]);
    const w = run(
      cal('UID:w\r\nDTSTART:20260105T100000Z\r\nRRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3'),
      undefined,
      'UTC',
    );
    expect(w.events.map((e) => new Date(e.start).toISOString().slice(0, 10))).toEqual([
      '2026-01-05',
      '2026-01-19',
      '2026-02-02',
    ]);
  });
  it('a series from years ago expands only inside the range, quickly', () => {
    const t = performance.now();
    const { events } = run(
      cal('UID:old\r\nDTSTART:20100104T090000Z\r\nDTEND:20100104T091500Z\r\nRRULE:FREQ=DAILY'),
      range('2026-11-30T00:00:00Z', '2026-12-07T00:00:00Z'),
      'UTC',
    );
    expect(events).toHaveLength(7);
    expect(performance.now() - t).toBeLessThan(500);
  });
  it('FREQ=MINUTELY without an end is cut at 1,000 with a note', () => {
    const res = run(
      cal('UID:spam\r\nDTSTART:20260101T000000Z\r\nRRULE:FREQ=MINUTELY'),
      range('2026-11-30T00:00:00Z', '2026-12-07T00:00:00Z'),
      'UTC',
    );
    expect(res.events).toHaveLength(1000);
    expect(res.notes.join(' ')).toContain('first 1000');
  });
  it('rules it does not read show their first time and a note', () => {
    const res = run(
      cal('UID:pos\r\nDTSTART:20260105T100000Z\r\nRRULE:FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=-1'),
      undefined,
      'UTC',
    );
    expect(res.events).toHaveLength(1);
    expect(res.notes[0]).toContain('BYSETPOS');
  });
  it('a multi-day event that started before the range still shows', () => {
    const res = run(
      cal('UID:trip\r\nDTSTART:20261128T100000Z\r\nDTEND:20261202T100000Z'),
      range('2026-11-30T00:00:00Z', '2026-12-01T00:00:00Z'),
      'UTC',
    );
    expect(res.events).toHaveLength(1);
  });
  it('a time skipped by spring forward moves forward by the gap', () => {
    const res = run(cal('UID:s\r\nDTSTART;TZID=America/New_York:20260308T023000'), undefined);
    expect(new Date(res.events[0]!.start).toISOString()).toBe('2026-03-08T07:30:00.000Z');
  });
  it('an EU zone keeps 10:00 across its own change', () => {
    const res = run(
      cal('UID:eu\r\nDTSTART;TZID=Europe/Lisbon:20261023T100000\r\nRRULE:FREQ=DAILY;COUNT=4'),
      undefined,
    );
    expect(res.events.map((e) => new Date(e.start).toISOString().slice(11, 16))).toEqual([
      '09:00',
      '09:00',
      '10:00',
      '10:00',
    ]);
  });
  it('Windows zone names map to IANA', () => {
    const res = run(cal('UID:win\r\nDTSTART;TZID="Pacific Standard Time":20260601T090000'), undefined, 'UTC');
    expect(new Date(res.events[0]!.start).toISOString()).toBe('2026-06-01T16:00:00.000Z');
  });
});

describe('large and broken input', () => {
  it('parses a 5,000-event calendar in under a second', () => {
    const body = Array.from({ length: 5000 }, (_, i) => {
      const day = String((i % 28) + 1).padStart(2, '0');
      return `UID:e${i}\r\nDTSTART:202612${day}T${String(8 + (i % 9)).padStart(2, '0')}0000Z\r\nDURATION:PT30M\r\nSUMMARY:Event ${i}\r\nDESCRIPTION:${'x'.repeat(200)}`;
    });
    const text = cal(...body);
    const before = process.memoryUsage().heapUsed;
    const t = performance.now();
    const res = run(text, range('2026-12-01T00:00:00Z', '2026-12-08T00:00:00Z'), 'UTC');
    expect(performance.now() - t).toBeLessThan(1000);
    expect(res.events.length).toBe(1000); // the range cap
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(60 * 1024 * 1024);
  });

  it('survives 10,000 mutated files without throwing or hanging', () => {
    const base = fixture('weekly-dst.ics');
    let seed = 42;
    const rand = () => {
      seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const junk = [
      '\r\n',
      ':',
      ';',
      '"',
      '\\',
      'BEGIN:VEVENT',
      'END:VEVENT',
      'RRULE:FREQ=DAILY',
      '=',
      ',',
      ' ',
      'T',
      'Z',
      '9',
    ];
    const t = performance.now();
    for (let i = 0; i < 10_000; i++) {
      let s = base;
      for (let k = 0; k < 4; k++) {
        const at = Math.floor(rand() * s.length);
        const cut = Math.floor(rand() * 20);
        s = s.slice(0, at) + junk[Math.floor(rand() * junk.length)] + s.slice(at + cut);
      }
      const res = run(s, range('2026-10-01T00:00:00Z', '2026-12-01T00:00:00Z'));
      for (const e of res.events) {
        expect(Number.isFinite(e.start)).toBe(true);
        expect(e.end).toBeGreaterThanOrEqual(e.start);
      }
    }
    expect(performance.now() - t).toBeLessThan(60_000);
  }, 90_000);

  it('a pathological line does not slow the parser down', () => {
    const t = performance.now();
    parseIcs(
      `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nX${';a="'.repeat(20_000)}\r\nSUMMARY:${'\\,'.repeat(50_000)}\r\nDTSTART:20261201T000000Z\r\nEND:VEVENT\r\nEND:VCALENDAR`,
    );
    expect(performance.now() - t).toBeLessThan(500);
  });
});
