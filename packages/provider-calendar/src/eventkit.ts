/**
 * The calendars on this Mac (EventKit). The app's main process holds the Calendar permission
 * (it has Strukt's bundle identity) and reads them, then hands the events to the engine. This
 * provider maps what it hands over and keeps only what Today needs.
 */
import type { CalendarEvent, CalendarProvider, CalendarResponse } from '@strukt/providers';
import { findJoinLink } from './joinLink';

/** One event as the app's EventKit reader gives it. */
export interface EventKitEvent {
  /** EKEvent's calendarItemExternalIdentifier, or its eventIdentifier. */
  id: string;
  /** The occurrence's own start, when the event repeats. */
  occurrenceStart?: number;
  calendarId: string;
  start: number;
  end: number;
  allDay: boolean;
  title?: string;
  location?: string;
  notes?: string;
  url?: string;
  /** EKParticipantStatus of the current user, as a word. */
  status?: 'accepted' | 'tentative' | 'declined' | 'pending' | 'unknown';
  organizerIsMe?: boolean;
  availability?: 'busy' | 'free' | 'tentative' | 'unavailable' | 'not_supported';
  cancelled?: boolean;
  repeats?: boolean;
  attendeeCount?: number;
}

export type EventKitReader = (range: {
  from: number;
  to: number;
  calendars?: readonly string[];
}) => Promise<
  | { ok: true; events: EventKitEvent[] }
  | { ok: false; reason: 'denied' | 'restricted' | 'not_determined' | 'unavailable' }
>;

const RESPONSES: Record<NonNullable<EventKitEvent['status']>, CalendarResponse> = {
  accepted: 'accepted',
  tentative: 'tentative',
  declined: 'declined',
  pending: 'needs_action',
  unknown: 'accepted',
};

const DENIED: Record<string, string> = {
  denied:
    'Strukt isn’t allowed to read your calendars. Turn it on in System Settings › Privacy & Security › Calendars.',
  restricted: 'Calendar access is restricted on this Mac.',
  not_determined: 'Strukt hasn’t asked for your calendars yet. Turn on Use calendars on this Mac.',
  unavailable: 'Open the Strukt app to read the calendars on this Mac.',
};

export function mapEventKit(e: EventKitEvent, sourceId: string): CalendarEvent {
  const joinUrl = findJoinLink([e.url, e.location, e.notes]);
  const uid = e.repeats ? `${e.id}@${e.occurrenceStart ?? e.start}` : e.id;
  return {
    sourceId,
    uid,
    ...(e.repeats ? { seriesUid: e.id } : {}),
    start: e.start,
    end: Math.max(e.end, e.start),
    allDay: e.allDay,
    title: (e.title ?? '').slice(0, 500) || 'Busy',
    ...(e.location ? { location: e.location.slice(0, 2000) } : {}),
    ...(e.notes ? { description: e.notes.slice(0, 8000) } : {}),
    ...(joinUrl ? { joinUrl } : {}),
    myResponse: e.organizerIsMe ? 'organizer' : RESPONSES[e.status ?? 'unknown'],
    busy: e.availability !== 'free',
    cancelled: Boolean(e.cancelled),
    attendeeCount: Math.max(0, Math.floor(e.attendeeCount ?? 0)),
  };
}

export function createEventKitCalendar(options: {
  id: string;
  displayName?: string;
  read: EventKitReader;
  calendars?: () => readonly string[] | undefined;
}): CalendarProvider {
  return {
    id: options.id,
    displayName: options.displayName ?? 'Calendars on this Mac',
    async listEvents(range) {
      const calendars = options.calendars?.();
      const result = await options.read({ ...range, ...(calendars ? { calendars } : {}) });
      if (!result.ok) throw new Error(DENIED[result.reason] ?? DENIED.unavailable);
      const events = result.events
        .slice(0, 1000)
        .map((e) => mapEventKit(e, options.id))
        .filter((e) => e.end > range.from && e.start < range.to)
        .sort((a, b) => a.start - b.start);
      return {
        events,
        ...(result.events.length > 1000
          ? { notes: ['Only the first 1000 events in this range are shown.'] }
          : {}),
      };
    },
    async check() {
      const now = Date.now();
      const result = await options.read({ from: now, to: now + 60_000 });
      return result.ok
        ? { ok: true as const }
        : { ok: false as const, reason: DENIED[result.reason] ?? DENIED.unavailable! };
    },
  };
}
