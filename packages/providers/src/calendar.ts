/**
 * Calendars (ADR 0076): a calendar address (ICS) everywhere, the Mac's own calendars in the app.
 * Events carry what Today needs and nothing more: never attendee addresses, only how many.
 */
export type CalendarResponse = 'accepted' | 'tentative' | 'declined' | 'needs_action' | 'organizer';

export interface CalendarEvent {
  /** The calendar source it came from. */
  sourceId: string;
  /** One occurrence: the series uid plus its start. */
  uid: string;
  /** The series it repeats in, when it repeats. */
  seriesUid?: string;
  /** Epoch ms. An all-day event runs from local midnight to the next local midnight. */
  start: number;
  end: number;
  allDay: boolean;
  title: string;
  location?: string;
  description?: string;
  /** An https meeting link found in the event (see provider-calendar's joinLink). */
  joinUrl?: string;
  myResponse: CalendarResponse;
  /** False for a free (transparent) event. */
  busy: boolean;
  cancelled: boolean;
  attendeeCount: number;
}

export interface CalendarRange {
  from: number;
  to: number;
}

export interface CalendarListResult {
  events: CalendarEvent[];
  /** Why some events were left out (a cut recurrence, too many occurrences), in plain words. */
  notes?: string[];
}

export interface CalendarProvider {
  readonly id: string;
  readonly displayName: string;
  listEvents(range: CalendarRange): Promise<CalendarListResult>;
  check(): Promise<{ ok: true } | { ok: false; reason: string }>;
}

/** An event that takes your time: not declined, not cancelled, not free. */
export function isBusy(event: CalendarEvent): boolean {
  return event.busy && !event.cancelled && event.myResponse !== 'declined';
}
