/**
 * The brief (D36.3): your day in one view. A headline, meetings with what they link to, free
 * focus time, the top items, what happened overnight and yesterday's pick. Written from data,
 * plain words, no semicolons.
 */
import { isBusy, type CalendarEvent } from '@strukt/providers';
import { freeBlocks, freeMinutes } from './blocks';
import type { TodaySettings } from './config';
import type { TodayItem } from './items';
import type { MeetingLink } from './meetings';
import { clockTime, localParts, minutesText, weekdayOf, workDaySet } from './time';

export interface BriefMeeting {
  uid: string;
  title: string;
  start: number;
  end: number;
  /** "10:00 AM". */
  time: string;
  allDay: boolean;
  joinUrl?: string;
  links: MeetingLink[];
  declined: boolean;
  /** How many people are invited. */
  people: number;
  /** Where it happens: "Google Meet", "Zoom", a room. */
  place?: string;
  /** Time blocked on your calendar: no one else and no meeting link. */
  block: boolean;
}

const SERVICES: [RegExp, string][] = [
  [/(^|\.)meet\.google\.com$/, 'Google Meet'],
  [/(^|\.)zoom\.us$/, 'Zoom'],
  [/(^|\.)teams\.(microsoft|live)\.com$/, 'Microsoft Teams'],
  [/(^|\.)webex\.com$/, 'Webex'],
  [/(^|\.)whereby\.com$/, 'Whereby'],
  [/(^|\.)around\.co$/, 'Around'],
];

/** Where a meeting happens, in words: the call's service, else a short location. */
export function placeOf(e: Pick<CalendarEvent, 'joinUrl' | 'location'>): string | undefined {
  if (e.joinUrl) {
    try {
      const host = new URL(e.joinUrl).hostname.toLowerCase();
      const hit = SERVICES.find(([re]) => re.test(host));
      if (hit) return hit[1];
    } catch {
      // Not a URL: fall back to the location.
    }
  }
  const where = e.location?.trim();
  if (!where || /^[a-z]+:\/\//i.test(where) || where.length > 60) return e.joinUrl ? 'Video call' : undefined;
  return where;
}

export interface DayBrief {
  date: string;
  /** "Good morning, Ian." or "Good morning." when no name is set. */
  greeting: string;
  headline: string;
  meetings: BriefMeeting[];
  focusMinutes: number;
  items: TodayItem[];
  /** How many items there are in all. */
  itemCount: number;
  overnight: string | null;
  /** The item you picked at the end of yesterday. */
  seed?: { ref: string; title: string };
  dayOff: boolean;
  /** Calendar data is this old (ms) because Strukt is offline, when it is. */
  staleCalendarMs?: number;
  builtAt: number;
}

export interface BriefInputs {
  date: string;
  zone: string;
  now: number;
  settings: Pick<
    TodaySettings,
    'workDays' | 'workStart' | 'workEnd' | 'minBlockMinutes' | 'bufferMinutes'
  > & { name?: string };
  events: readonly CalendarEvent[];
  items: readonly TodayItem[];
  links: (event: CalendarEvent) => MeetingLink[];
  overnight: string | null;
  seed?: { ref: string; title: string };
  /** When calendars last synced, when offline. */
  calendarSyncedAt?: number;
  /** No calendar is connected: the headline leaves out meetings and free time. */
  noCalendar?: boolean;
  offline?: boolean;
}

export const BRIEF_ITEMS = 7;

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The greeting for the hour: morning until noon, afternoon until 6 PM, then evening. */
export function greeting(hour: number, name?: string): string {
  const part = hour < 5 ? 'evening' : hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
  const who = name?.trim();
  return who ? `Good ${part}, ${who}.` : `Good ${part}.`;
}

export function buildBrief(input: BriefInputs): DayBrief {
  const { date, zone, now, settings } = input;
  const dayOff = !workDaySet(settings.workDays).has(weekdayOf(date));
  const meetings: BriefMeeting[] = input.events
    .filter((e) => !e.cancelled)
    .filter((e) => isBusy(e) || e.myResponse === 'declined' || !e.allDay)
    .sort((a, b) => a.start - b.start)
    .map((e) => ({
      uid: e.uid,
      title: e.title,
      start: e.start,
      end: e.end,
      time: e.allDay ? 'All day' : clockTime(e.start, zone),
      allDay: e.allDay,
      ...(e.joinUrl ? { joinUrl: e.joinUrl } : {}),
      links: input.links(e),
      declined: e.myResponse === 'declined',
      people: e.attendeeCount,
      ...(placeOf(e) ? { place: placeOf(e)! } : {}),
      block: !e.joinUrl && e.attendeeCount <= 1,
    }));
  const attending = meetings.filter((m) => !m.declined && !m.allDay);
  const focusMinutes = dayOff ? 0 : freeMinutes(freeBlocks(date, zone, input.events, settings, now));
  const blocking = input.items.filter((i) => i.blocking).length;

  const parts: string[] = [];
  if (dayOff) {
    parts.push('A day off');
    if (input.items.length)
      parts.push(`${count(input.items.length, 'thing waits', 'things wait')} for your next work day`);
  } else {
    if (!input.noCalendar) {
      parts.push(attending.length ? count(attending.length, 'meeting', 'meetings') : 'No meetings');
      parts.push(focusMinutes ? `${minutesText(focusMinutes)} to focus` : 'no free time left');
    }
    if (blocking) parts.push(`${count(blocking, 'agent waits', 'agents wait')} on you`);
    else if (input.items.length) parts.push(`${count(input.items.length, 'thing needs', 'things need')} you`);
    else parts.push('nothing waits on you');
  }
  const headline = `${parts.join(', ').replace(/^./, (c) => c.toUpperCase())}.`;

  const stale =
    input.offline && input.calendarSyncedAt !== undefined && now - input.calendarSyncedAt > 30 * 60_000
      ? now - input.calendarSyncedAt
      : undefined;

  return {
    date,
    greeting: greeting(localParts(now, zone).h, settings.name),
    headline,
    meetings,
    focusMinutes,
    items: input.items.slice(0, BRIEF_ITEMS),
    itemCount: input.items.length,
    overnight: input.overnight,
    ...(input.seed ? { seed: input.seed } : {}),
    dayOff,
    ...(stale !== undefined ? { staleCalendarMs: stale } : {}),
    builtAt: now,
  };
}

/** The brief as one plain message, for Home's first message of the day. */
export function briefText(b: DayBrief): string {
  const lines = [`${b.greeting} ${b.headline}`];
  if (b.seed) lines.push(`You picked ${b.seed.title} to start with.`);
  const next = b.meetings.filter((m) => !m.declined && !m.allDay && m.end > b.builtAt).slice(0, 3);
  if (next.length) lines.push(`Meetings: ${next.map((m) => `${m.title} at ${m.time}`).join(', ')}.`);
  if (b.items.length)
    lines.push(
      `First up: ${b.items
        .slice(0, 3)
        .map((i) => i.title)
        .join(', ')}.`,
    );
  if (b.overnight) lines.push(b.overnight);
  if (b.staleCalendarMs)
    lines.push(
      `Your calendar is from ${minutesText(b.staleCalendarMs / 60_000)} ago because you're offline.`,
    );
  return lines.join('\n\n');
}

export const weekdayName = (date: string) => WEEKDAY[weekdayOf(date)]!;
