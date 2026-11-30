/** @strukt/provider-calendar: a calendar address (ICS), and the Mac's calendars through the app. */
import type { CalendarListResult, CalendarProvider, CalendarRange } from '@strukt/providers';
import { fetchIcs, type IcsFetchDeps } from './fetch';
import { parseIcs } from './ics';
import { expand } from './recurrence';
import { localZone } from './zone';

export { fetchIcs, normalizeAddress, addressHost, CalendarFetchError, ICS_MAX_BYTES } from './fetch';
export { parseIcs } from './ics';
export { expand, MAX_OCCURRENCES } from './recurrence';
export { findJoinLink, safeJoinUrl, isMeetingHost } from './joinLink';
export { createEventKitCalendar, type EventKitReader, type EventKitEvent } from './eventkit';

export interface IcsCalendarOptions {
  id: string;
  displayName: string;
  /** Reads the address from the secret store each time, so it is never kept in memory long. */
  address: () => Promise<string | undefined>;
  /** Your addresses, to find your response to each event. */
  me?: readonly string[];
  zone?: string;
  deps?: IcsFetchDeps;
}

/** A calendar address as a provider. */
export function createIcsCalendar(options: IcsCalendarOptions): CalendarProvider {
  const read = async (): Promise<string> => {
    const address = await options.address();
    if (!address) throw new Error('The calendar address is missing. Add it again in Settings.');
    return fetchIcs(address, options.deps);
  };
  return {
    id: options.id,
    displayName: options.displayName,
    async listEvents(range: CalendarRange): Promise<CalendarListResult> {
      const parsed = parseIcs(await read());
      const result = expand(parsed.events, range, {
        sourceId: options.id,
        zone: options.zone ?? localZone(),
        ...(options.me ? { me: options.me } : {}),
      });
      const notes = [...parsed.notes, ...result.notes];
      return { events: result.events, ...(notes.length ? { notes } : {}) };
    },
    async check() {
      try {
        parseIcs(await read());
        return { ok: true as const };
      } catch (error) {
        return { ok: false as const, reason: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
