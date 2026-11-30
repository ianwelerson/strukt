/**
 * Calendar sources and their sync (D36.1). Events are cached from yesterday to 7 days ahead.
 * Sync runs every 10 min while Today is on and online, every 30 in low bandwidth, and not at all
 * offline. A calendar address is a secret: it lives in the Keychain, never in the database,
 * events or logs, and is read only when a sync needs it.
 */
import {
  and,
  asc,
  calendarEvents,
  calendarSources,
  eq,
  gt,
  lt,
  or,
  type CalendarSourceRow,
  type Database,
} from '@strukt/db';
import type { CalendarEvent, CalendarProvider, CalendarRange, SecretStore } from '@strukt/providers';
import { newId, StruktError } from '@strukt/shared';
import { z } from 'zod';
import { localDate, nextDate, atLocal, type TodayClock } from './time';

export const SYNC_EVERY_MS = 10 * 60_000;
export const SYNC_EVERY_LOW_BANDWIDTH_MS = 30 * 60_000;
/** Most calendar sources at once. */
export const MAX_SOURCES = 10;

export const AddCalendarAddressInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    /** The secret address. Only ever stored in the Keychain. */
    address: z.string().trim().min(8).max(4096),
    /** Your addresses, to find your response to each event. Compared on this Mac, never sent. */
    me: z.array(z.string().trim().email().max(200)).max(5).optional(),
  })
  .strict();
export const AddMacCalendarsInput = z
  .object({ calendars: z.array(z.string().min(1).max(200)).max(100).optional() })
  .strict();
export const CalendarSourceIdInput = z.object({ id: z.string().min(1).max(64) }).strict();

/** A source as Settings shows it: never its address. */
export interface CalendarSourceView {
  id: string;
  kind: CalendarSourceRow['kind'];
  name: string;
  enabled: boolean;
  host: string | null;
  calendars: string[];
  lastSyncAt: number | null;
  lastError: string | null;
  notes: string[];
}

export type TravelModeName = 'normal' | 'low_bandwidth' | 'offline';

export interface CalendarSyncDeps {
  database: Database;
  secrets: SecretStore;
  clock: TodayClock;
  mode: () => TravelModeName;
  /** Today is on. Off: nothing syncs. */
  enabled: () => boolean;
  /** Makes the provider for a source (the API wires provider-calendar in). */
  providerFor: (
    source: CalendarSourceView,
    secret: () => Promise<string | undefined>,
    me: () => Promise<string[]>,
  ) => CalendarProvider;
  /** The host of an address, or undefined when it isn't one. */
  hostOf: (address: string) => string | undefined;
}

export const secretNameFor = (id: string) => `calendar.address.${id}`;
const meNameFor = (id: string) => `calendar.me.${id}`;

const view = (r: CalendarSourceRow): CalendarSourceView => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  enabled: r.enabled,
  host: r.host,
  calendars: r.calendars,
  lastSyncAt: r.lastSyncAt,
  lastError: r.lastError,
  notes: r.notes,
});

/** The range events are kept for: from the start of yesterday to 7 days ahead. */
export function keptRange(now: number, zone: string): CalendarRange {
  const today = localDate(now, zone);
  return {
    from: atLocal(nextDate(today, -1), '00:00', zone),
    to: atLocal(nextDate(today, 8), '00:00', zone),
  };
}

export function createCalendarSync(deps: CalendarSyncDeps) {
  const { database } = deps;
  const { db, events } = database;
  let syncing: Promise<{ synced: number; failed: number }> | null = null;

  const row = (id: string) => {
    const r = db.select().from(calendarSources).where(eq(calendarSources.id, id)).get();
    if (!r) throw new StruktError('NOT_FOUND', 'That calendar isn’t connected.');
    return r;
  };

  function interval(): number | null {
    const m = deps.mode();
    if (m === 'offline') return null;
    return m === 'low_bandwidth' ? SYNC_EVERY_LOW_BANDWIDTH_MS : SYNC_EVERY_MS;
  }

  async function syncOne(r: CalendarSourceRow): Promise<boolean> {
    const v = view(r);
    const provider = deps.providerFor(
      v,
      () => (r.secretRef ? deps.secrets.get(r.secretRef) : Promise.resolve(undefined)),
      () => api.meFor(r.id),
    );
    const range = keptRange(deps.clock.now(), deps.clock.zone());
    try {
      const result = await provider.listEvents(range);
      database.transaction(() => {
        db.delete(calendarEvents).where(eq(calendarEvents.sourceId, r.id)).run();
        for (const e of result.events.slice(0, 1000)) {
          db.insert(calendarEvents)
            .values({
              sourceId: r.id,
              uid: e.uid.slice(0, 600),
              seriesUid: e.seriesUid ?? null,
              start: e.start,
              end: e.end,
              allDay: e.allDay,
              title: e.title,
              location: e.location ?? null,
              description: e.description ?? null,
              joinUrl: e.joinUrl ?? null,
              myResponse: e.myResponse,
              busy: e.busy,
              cancelled: e.cancelled,
              attendeeCount: e.attendeeCount,
            })
            .onConflictDoNothing()
            .run();
        }
        db.update(calendarSources)
          .set({
            lastSyncAt: deps.clock.now(),
            lastError: null,
            notes: result.notes ?? [],
            updatedAt: deps.clock.now(),
          })
          .where(eq(calendarSources.id, r.id))
          .run();
        // Ids and counts only: never titles, addresses or the calendar's address.
        events.append({
          type: 'calendar.synced',
          subjectType: 'calendar_source',
          subjectId: r.id,
          data: { count: result.events.length },
        });
      });
      return true;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const safe = redactAddress(reason);
      db.update(calendarSources)
        .set({ lastError: safe, updatedAt: deps.clock.now() })
        .where(eq(calendarSources.id, r.id))
        .run();
      events.append({
        type: 'calendar.sync_failed',
        subjectType: 'calendar_source',
        subjectId: r.id,
        data: { reason: safe },
      });
      return false;
    }
  }

  /** Takes anything that looks like a URL path or query out of a message: only the host may show. */
  function redactAddress(message: string): string {
    const out = message.replace(/\b(?:https?|webcal):\/\/[^\s"')]+/gi, (m) => {
      try {
        return new URL(m.replace(/^webcal/i, 'https')).hostname;
      } catch {
        return 'the calendar';
      }
    });
    return out.slice(0, 300);
  }

  function prune(now: number) {
    const range = keptRange(now, deps.clock.zone());
    db.delete(calendarEvents)
      .where(or(lt(calendarEvents.end, range.from), gt(calendarEvents.start, range.to)))
      .run();
  }

  const api = {
    list(): CalendarSourceView[] {
      return db.select().from(calendarSources).orderBy(asc(calendarSources.createdAt)).all().map(view);
    },

    /** Adds a calendar address. Only its host is kept in the database. */
    async addAddress(input: z.input<typeof AddCalendarAddressInput>): Promise<CalendarSourceView> {
      const { name, address, me } = AddCalendarAddressInput.parse(input);
      const host = deps.hostOf(address);
      if (!host)
        throw new StruktError(
          'INVALID_INPUT',
          'That isn’t a calendar address. Copy the secret address in iCal format.',
        );
      if (api.list().length >= MAX_SOURCES)
        throw new StruktError('CONFLICT', `Connect at most ${MAX_SOURCES} calendars.`);
      const id = newId('cal');
      await deps.secrets.set(secretNameFor(id), address);
      if (me?.length) await deps.secrets.set(meNameFor(id), me.join(','));
      db.insert(calendarSources)
        .values({ id, kind: 'ics', name, secretRef: secretNameFor(id), host })
        .run();
      events.append({
        type: 'calendar.source_added',
        subjectType: 'calendar_source',
        subjectId: id,
        data: { kind: 'ics' },
      });
      return view(row(id));
    },

    /** The calendars on this Mac (the app reads them). */
    addMacCalendars(input: z.input<typeof AddMacCalendarsInput> = {}): CalendarSourceView {
      const { calendars } = AddMacCalendarsInput.parse(input);
      const existing = db.select().from(calendarSources).where(eq(calendarSources.kind, 'eventkit')).get();
      if (existing) {
        db.update(calendarSources)
          .set({ calendars: calendars ?? [], enabled: true, updatedAt: deps.clock.now() })
          .where(eq(calendarSources.id, existing.id))
          .run();
        return view(row(existing.id));
      }
      const id = newId('cal');
      db.insert(calendarSources)
        .values({ id, kind: 'eventkit', name: 'Calendars on this Mac', calendars: calendars ?? [] })
        .run();
      events.append({
        type: 'calendar.source_added',
        subjectType: 'calendar_source',
        subjectId: id,
        data: { kind: 'eventkit' },
      });
      return view(row(id));
    },

    async remove(input: z.input<typeof CalendarSourceIdInput>): Promise<void> {
      const r = row(CalendarSourceIdInput.parse(input).id);
      if (r.secretRef) await deps.secrets.delete(r.secretRef);
      await deps.secrets.delete(meNameFor(r.id)).catch(() => undefined);
      db.delete(calendarSources).where(eq(calendarSources.id, r.id)).run();
      events.append({
        type: 'calendar.source_removed',
        subjectType: 'calendar_source',
        subjectId: r.id,
        data: {},
      });
    },

    /** Your own addresses for a source, from the Keychain. */
    async meFor(id: string): Promise<string[]> {
      const v = await deps.secrets.get(meNameFor(id)).catch(() => undefined);
      return v ? v.split(',').filter(Boolean) : [];
    },

    /** Syncs every enabled source now. Offline, nothing syncs. One sync at a time. */
    async sync(): Promise<{ synced: number; failed: number; skipped?: 'offline' | 'off' }> {
      if (!deps.enabled()) return { synced: 0, failed: 0, skipped: 'off' };
      if (deps.mode() === 'offline') return { synced: 0, failed: 0, skipped: 'offline' };
      if (syncing) return syncing;
      syncing = (async () => {
        let synced = 0;
        let failed = 0;
        for (const r of db.select().from(calendarSources).where(eq(calendarSources.enabled, true)).all()) {
          if (await syncOne(r)) synced++;
          else failed++;
        }
        prune(deps.clock.now());
        return { synced, failed };
      })();
      try {
        return await syncing;
      } finally {
        syncing = null;
      }
    },

    /** When the next sync is due (epoch ms), or null when none will run. */
    nextSyncAt(): number | null {
      if (!deps.enabled()) return null;
      const every = interval();
      if (every === null) return null;
      const sources = db.select().from(calendarSources).where(eq(calendarSources.enabled, true)).all();
      if (!sources.length) return null;
      const oldest = Math.min(...sources.map((s) => s.lastSyncAt ?? 0));
      return Math.max(deps.clock.now(), oldest + every);
    },

    /** The oldest successful sync across sources, for "data is N min old". */
    syncedAt(): number | undefined {
      const sources = api.list().filter((s) => s.enabled);
      if (!sources.length) return undefined;
      const times = sources.map((s) => s.lastSyncAt ?? 0);
      return Math.min(...times) || undefined;
    },

    /** Cached events overlapping a range, in order. */
    events(range: CalendarRange): CalendarEvent[] {
      return db
        .select()
        .from(calendarEvents)
        .innerJoin(calendarSources, eq(calendarSources.id, calendarEvents.sourceId))
        .where(
          and(
            eq(calendarSources.enabled, true),
            gt(calendarEvents.end, range.from - 1),
            lt(calendarEvents.start, range.to),
          ),
        )
        .orderBy(asc(calendarEvents.start))
        .all()
        .map(({ calendar_events: e }) => ({
          sourceId: e.sourceId,
          uid: e.uid,
          ...(e.seriesUid ? { seriesUid: e.seriesUid } : {}),
          start: e.start,
          end: e.end,
          allDay: e.allDay,
          title: e.title,
          ...(e.location ? { location: e.location } : {}),
          ...(e.description ? { description: e.description } : {}),
          ...(e.joinUrl ? { joinUrl: e.joinUrl } : {}),
          myResponse: e.myResponse as CalendarEvent['myResponse'],
          busy: e.busy,
          cancelled: e.cancelled,
          attendeeCount: e.attendeeCount,
        }));
    },

    /** One event by uid. */
    event(uid: string): CalendarEvent | undefined {
      const range = keptRange(deps.clock.now(), deps.clock.zone());
      return api.events(range).find((e) => e.uid === uid);
    },
  };
  return api;
}
export type CalendarSync = ReturnType<typeof createCalendarSync>;
