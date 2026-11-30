/**
 * The calendars on this Mac (EventKit, D36.14), read only. A separate addon from the engine's,
 * loaded by the app's main process: it has Strukt's bundle identity, so macOS's Calendar prompt
 * names Strukt. Null where it can't load (not macOS, or not built).
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type CalendarAuthorization = 'authorized' | 'denied' | 'restricted' | 'not_determined' | 'write_only';

export interface MacCalendar {
  id: string;
  title: string;
  source?: string;
  color?: string;
}

/** One event as EventKit gives it, with only what Today keeps. Never attendee addresses. */
export interface MacEvent {
  id: string;
  occurrenceStart?: number;
  calendarId: string;
  start: number;
  end: number;
  allDay: boolean;
  title?: string;
  location?: string;
  notes?: string;
  url?: string;
  status?: 'accepted' | 'tentative' | 'declined' | 'pending' | 'unknown';
  organizerIsMe?: boolean;
  availability?: 'busy' | 'free' | 'tentative' | 'unavailable' | 'not_supported';
  cancelled?: boolean;
  repeats?: boolean;
  attendeeCount?: number;
}

export interface MacCalendars {
  authorization(): CalendarAuthorization;
  requestAccess(): Promise<boolean>;
  calendars(): MacCalendar[];
  events(fromMs: number, toMs: number, calendarIds?: readonly string[]): MacEvent[];
}

let loaded: MacCalendars | null | undefined;

/** The addon, or null where it isn't there. `file` overrides where it is (a packaged app). */
export function macCalendars(file?: string): MacCalendars | null {
  if (loaded !== undefined && !file) return loaded;
  if (process.platform !== 'darwin') return (loaded = null);
  // A CommonJS bundle (Electron's main process) has no import.meta.url: it passes `file` instead.
  const url = import.meta.url as string | undefined;
  const where =
    file ??
    process.env.STRUKT_CALENDAR_ADDON ??
    (url ? path.join(path.dirname(fileURLToPath(url)), '../build/Release/strukt_calendar.node') : undefined);
  if (!where) return (loaded = null);
  try {
    loaded = createRequire(path.resolve(where))(path.resolve(where)) as MacCalendars;
  } catch {
    loaded = null;
  }
  return loaded;
}
