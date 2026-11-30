/**
 * Free blocks: work hours minus busy events minus a buffer before each meeting, without gaps
 * shorter than the minimum. All-day events count only when marked busy (a holiday or an
 * out-of-office), and then they take the whole day.
 */
import { isBusy, type CalendarEvent } from '@strukt/providers';
import type { TodaySettings } from './config';
import { atLocal, weekdayOf, workDaySet } from './time';

export interface FreeBlock {
  start: number;
  end: number;
  minutes: number;
}

export interface WorkWindow {
  start: number;
  end: number;
  /** False on a day off. */
  workDay: boolean;
}

export function workWindow(
  date: string,
  zone: string,
  s: Pick<TodaySettings, 'workDays' | 'workStart' | 'workEnd'>,
): WorkWindow {
  const start = atLocal(date, s.workStart, zone);
  const end = atLocal(date, s.workEnd, zone);
  return { start, end: Math.max(start, end), workDay: workDaySet(s.workDays).has(weekdayOf(date)) };
}

/** Meetings that take your time in a window, all-day ones only when busy. */
export function busyEvents(events: readonly CalendarEvent[], from: number, to: number): CalendarEvent[] {
  return events.filter((e) => isBusy(e) && e.end > from && e.start < to && e.end > e.start);
}

/**
 * The free blocks of a day. `from` cuts the start (now, for the rest of today). Never returns a
 * block outside work hours, over a busy event or its buffer, or shorter than the minimum.
 */
export function freeBlocks(
  date: string,
  zone: string,
  events: readonly CalendarEvent[],
  s: Pick<TodaySettings, 'workDays' | 'workStart' | 'workEnd' | 'minBlockMinutes' | 'bufferMinutes'>,
  from?: number,
): FreeBlock[] {
  const win = workWindow(date, zone, s);
  if (!win.workDay) return [];
  const start = Math.max(win.start, from ?? win.start);
  if (start >= win.end) return [];
  const buffer = s.bufferMinutes * 60_000;
  const taken = busyEvents(events, win.start, win.end + buffer)
    .map((e) => ({ start: e.allDay ? win.start : e.start - buffer, end: e.allDay ? win.end : e.end }))
    .sort((a, b) => a.start - b.start);
  const blocks: FreeBlock[] = [];
  let cursor = start;
  const add = (a: number, b: number) => {
    const minutes = Math.floor((b - a) / 60_000);
    if (minutes >= s.minBlockMinutes) blocks.push({ start: a, end: b, minutes });
  };
  for (const t of taken) {
    if (t.end <= cursor) continue;
    if (t.start > cursor) add(cursor, Math.min(t.start, win.end));
    cursor = Math.max(cursor, t.end);
    if (cursor >= win.end) break;
  }
  if (cursor < win.end) add(cursor, win.end);
  return blocks;
}

/** Free minutes in blocks. */
export const freeMinutes = (blocks: readonly FreeBlock[]) => blocks.reduce((n, b) => n + b.minutes, 0);
