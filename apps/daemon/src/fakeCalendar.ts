/**
 * A fake calendar address for the soak (D36.20), on the fake agent only: with
 * `STRUKT_FAKE_AGENT=1` and `STRUKT_FAKE_CALENDAR=1`, calendar addresses on `calendar.soak.test`
 * are answered in memory, behind the real outbound guard and the real ICS reader. Nothing opens
 * a socket. A meeting every 20 minutes lasting 15, and every 10 minutes the file changes: one
 * meeting moves, one is cancelled, one is added. Files in the data folder make it fail:
 * `fake-calendar-down` answers 503, `fake-calendar-broken` sends a broken file,
 * `fake-calendar-huge` sends 6 MB.
 */
import { calendarProviderFor } from '@strukt/api';
import { createIcsCalendar } from '@strukt/provider-calendar';
import type { IcsSender } from '@strukt/provider-calendar/fetch';
import { envClock, type CalendarSourceView } from '@strukt/core';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const FAKE_CALENDAR_HOST = 'calendar.soak.test';
const EVERY = 20 * 60_000;
const LENGTH = 15 * 60_000;

const stamp = (ms: number) => `${new Date(ms).toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;

/** The calendar file at a time: today and tomorrow, changed every 10 minutes. */
export function soakCalendar(now: number): string {
  const round = Math.floor(now / 600_000);
  const dayStart = Math.floor(now / 86_400_000) * 86_400_000;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Strukt soak//EN'];
  for (let i = 0; i < (2 * 86_400_000) / EVERY; i++) {
    let start = dayStart + i * EVERY;
    if (i % 11 === round % 11) start += 5 * 60_000; // moved
    lines.push(
      'BEGIN:VEVENT',
      `UID:soak-${i}`,
      `DTSTART:${stamp(start)}`,
      `DTEND:${stamp(start + LENGTH)}`,
      `SUMMARY:Soak meeting ${i}`,
    );
    lines.push(
      'LOCATION:https://meet.google.com/soak-soak-soak',
      'ATTENDEE;PARTSTAT=ACCEPTED:mailto:soak@example.invalid',
    );
    if (i % 7 === round % 7) lines.push('STATUS:CANCELLED');
    lines.push('END:VEVENT');
  }
  lines.push(
    'BEGIN:VEVENT',
    `UID:soak-added-${round}`,
    `DTSTART:${stamp(round * 600_000 + 7 * 60_000)}`,
    'DURATION:PT10M',
    `SUMMARY:Added ${round}`,
    'END:VEVENT',
    'END:VCALENDAR',
  );
  return lines.join('\r\n');
}

export function fakeCalendarFromEnv(
  env: NodeJS.ProcessEnv,
  home: string,
): typeof calendarProviderFor | undefined {
  if (env.STRUKT_FAKE_AGENT !== '1' || env.STRUKT_FAKE_CALENDAR !== '1') return undefined;
  const send: IcsSender = async ({ url }) => {
    const body = (text: string) =>
      (async function* () {
        yield text;
      })();
    if (url.hostname !== FAKE_CALENDAR_HOST) return { status: 404, headers: {}, body: body('') };
    if (existsSync(join(home, 'fake-calendar-down'))) return { status: 503, headers: {}, body: body('') };
    if (existsSync(join(home, 'fake-calendar-broken')))
      return {
        status: 200,
        headers: { 'content-type': 'text/calendar' },
        body: body('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:2026'),
      };
    if (existsSync(join(home, 'fake-calendar-huge')))
      return {
        status: 200,
        headers: { 'content-type': 'text/calendar' },
        body: body('x'.repeat(6 * 1024 * 1024)),
      };
    return {
      status: 200,
      headers: { 'content-type': 'text/calendar' },
      body: body(soakCalendar(Date.now())),
    };
  };
  const resolve = async () => [{ address: '93.184.216.34', family: 4 as const }];
  return (
    source: CalendarSourceView,
    secret: () => Promise<string | undefined>,
    me?: () => Promise<string[]>,
  ) =>
    source.kind === 'ics'
      ? createIcsCalendar({
          id: source.id,
          displayName: source.name,
          address: secret,
          me: ['soak@example.invalid'],
          deps: { send, resolve },
        })
      : calendarProviderFor(source, secret, me);
}

export const DEMO_CALENDAR_HOST = 'calendar.demo.test';

/** The demo's calendar (STRUKT_DEMO=1): an ordinary work day today and tomorrow, in this Mac's time. */
export function demoCalendar(now: number): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Strukt demo//EN'];
  const day = [
    ['standup', '09:30', 15, 'Team standup', 'https://meet.google.com/hbr-stnd-upx', 5],
    ['launch', '11:00', 45, 'Waitlist launch review (HBR-30)', 'https://harbor.zoom.us/j/81234567890', 4],
    ['maya', '14:00', 30, '1:1 with Maya', 'https://meet.google.com/hbr-maya-one', 2],
    ['pricing', '16:00', 30, 'Pricing page sync, HBR-12', 'https://meet.google.com/hbr-pric-ing', 3],
  ] as const;
  for (const offset of [0, 1]) {
    for (const [id, at, minutes, title, join, people] of day) {
      const d = new Date(now);
      d.setDate(d.getDate() + offset);
      const [h, m] = at.split(':').map(Number) as [number, number];
      d.setHours(h, m, 0, 0);
      const start = d.getTime();
      lines.push(
        'BEGIN:VEVENT',
        `UID:demo-${id}-${offset}@harbor.example`,
        `DTSTART:${stamp(start)}`,
        `DTEND:${stamp(start + minutes * 60_000)}`,
        `SUMMARY:${title}`,
      );
      lines.push(`LOCATION:${join}`, 'ATTENDEE;PARTSTAT=ACCEPTED:mailto:you@harbor.example');
      for (let i = 1; i < people; i++)
        lines.push(`ATTENDEE;PARTSTAT=ACCEPTED:mailto:teammate${i}@harbor.example`);
      lines.push('END:VEVENT');
    }
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

/** In demo mode, addresses on `calendar.demo.test` are answered in memory with `demoCalendar`. */
export function demoCalendarFromEnv(env: NodeJS.ProcessEnv): typeof calendarProviderFor | undefined {
  if (env.STRUKT_DEMO !== '1') return undefined;
  // Today's clock, so STRUKT_FAKE_NOW moves the demo's day with it.
  const clock = envClock(env);
  const send: IcsSender = async ({ url }) => {
    const text = url.hostname === DEMO_CALENDAR_HOST ? demoCalendar(clock.now()) : '';
    return {
      status: text ? 200 : 404,
      headers: { 'content-type': 'text/calendar' },
      body: (async function* () {
        yield text;
      })(),
    };
  };
  const resolve = async () => [{ address: '93.184.216.34', family: 4 as const }];
  return (source, secret, me) =>
    source.kind === 'ics'
      ? createIcsCalendar({
          id: source.id,
          displayName: source.name,
          address: secret,
          me: ['you@harbor.example'],
          deps: { send, resolve },
        })
      : calendarProviderFor(source, secret, me);
}
