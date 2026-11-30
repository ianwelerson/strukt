import type { CalendarEvent, CalendarListResult, CalendarProvider, CalendarRange } from './calendar';

export interface FakeCalendarOptions {
  id?: string;
  displayName?: string;
  /** A fixed list, or a generator asked for each range. */
  events?: readonly Partial<CalendarEvent>[] | ((range: CalendarRange) => Partial<CalendarEvent>[]);
  /** Makes every call fail with this reason. */
  failWith?: string;
}

/** Fills in an event's defaults so tests write only what matters. */
export function fakeEvent(partial: Partial<CalendarEvent>, sourceId = 'cal_fake'): CalendarEvent {
  const start = partial.start ?? 0;
  return {
    sourceId,
    uid: partial.uid ?? `evt_${start}`,
    start,
    end: partial.end ?? start + 30 * 60_000,
    allDay: partial.allDay ?? false,
    title: partial.title ?? 'Meeting',
    myResponse: partial.myResponse ?? 'accepted',
    busy: partial.busy ?? true,
    cancelled: partial.cancelled ?? false,
    attendeeCount: partial.attendeeCount ?? 2,
    ...(partial.seriesUid ? { seriesUid: partial.seriesUid } : {}),
    ...(partial.location ? { location: partial.location } : {}),
    ...(partial.description ? { description: partial.description } : {}),
    ...(partial.joinUrl ? { joinUrl: partial.joinUrl } : {}),
  };
}

/** A calendar for tests and demo data: a list of events, or a generator, and no network. */
export function createFakeCalendar(options: FakeCalendarOptions = {}): CalendarProvider & {
  calls: CalendarRange[];
  setEvents(events: FakeCalendarOptions['events']): void;
  setFailure(reason: string | undefined): void;
} {
  const id = options.id ?? 'cal_fake';
  let events = options.events ?? [];
  let failWith = options.failWith;
  const calls: CalendarRange[] = [];
  return {
    id,
    displayName: options.displayName ?? 'Test calendar',
    calls,
    setEvents(next) {
      events = next ?? [];
    },
    setFailure(reason) {
      failWith = reason;
    },
    listEvents(range): Promise<CalendarListResult> {
      calls.push(range);
      if (failWith) return Promise.reject(new Error(failWith));
      const list = typeof events === 'function' ? events(range) : events;
      return Promise.resolve({
        events: list
          .map((e) => fakeEvent(e, id))
          .filter((e) => e.end > range.from && e.start < range.to)
          .sort((a, b) => a.start - b.start),
      });
    },
    check() {
      return Promise.resolve(failWith ? { ok: false as const, reason: failWith } : { ok: true as const });
    },
  };
}
