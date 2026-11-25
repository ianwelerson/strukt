import { and, asc, desc, eq, gt, inArray, lt, sql, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { events, type EventRow, type Json } from './schema';

export interface NewEvent {
  /** Dotted name such as `space.paused` or `queue.brief_added`. */
  type: string;
  subjectType?: string;
  subjectId?: string;
  data?: Record<string, Json>;
}

export interface EventQuery {
  /** Only events with a larger sequence number. */
  after?: number;
  /** Only events with a smaller sequence number. */
  before?: number;
  types?: readonly string[];
  subjectType?: string;
  subjectId?: string;
  /** Default 500. */
  limit?: number;
  /** Newest first, for reading the latest few. Default oldest first. */
  newest?: boolean;
}

export type EventListener = (event: EventRow) => void;

/**
 * The append-only event log. Rows are never changed or removed (SQL triggers enforce it);
 * every append is announced to in-process listeners for live subscriptions.
 */
export class EventStore {
  readonly #db: BetterSQLite3Database<Record<string, unknown>>;
  readonly #listeners = new Set<EventListener>();
  #buffer: EventRow[] | null = null;

  constructor(db: BetterSQLite3Database<Record<string, unknown>>) {
    this.#db = db;
  }

  append(event: NewEvent): EventRow {
    const row = this.#db
      .insert(events)
      .values({
        type: event.type,
        subjectType: event.subjectType ?? null,
        subjectId: event.subjectId ?? null,
        data: event.data ?? {},
      })
      .returning()
      .get();
    if (this.#buffer) this.#buffer.push(row);
    else this.#emit(row);
    return row;
  }

  list(query: EventQuery = {}): EventRow[] {
    const where: SQL[] = [];
    if (query.after !== undefined) where.push(gt(events.seq, query.after));
    if (query.before !== undefined) where.push(lt(events.seq, query.before));
    if (query.types?.length) where.push(inArray(events.type, [...query.types]));
    if (query.subjectType) where.push(eq(events.subjectType, query.subjectType));
    if (query.subjectId) where.push(eq(events.subjectId, query.subjectId));
    return this.#db
      .select()
      .from(events)
      .where(where.length ? and(...where) : undefined)
      .orderBy(query.newest ? desc(events.seq) : asc(events.seq))
      .limit(query.limit ?? 500)
      .all();
  }

  /** The newest event of one of these types, if any. */
  last(types: readonly string[]): EventRow | undefined {
    return this.#db
      .select()
      .from(events)
      .where(inArray(events.type, [...types]))
      .orderBy(desc(events.seq))
      .limit(1)
      .get();
  }

  /** The newest sequence number, or 0 when the log is empty. */
  lastSeq(): number {
    const row = this.#db
      .select({ seq: sql<number | null>`max(${events.seq})` })
      .from(events)
      .get();
    return row?.seq ?? 0;
  }

  /** Calls `listener` for every event appended from now on. Returns an unsubscribe function. */
  subscribe(listener: EventListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Holds announcements made inside `fn` until it returns; drops them if it throws. */
  buffered<T>(fn: () => T): T {
    if (this.#buffer) return fn();
    this.#buffer = [];
    let rows: EventRow[] = [];
    try {
      const result = fn();
      rows = this.#buffer;
      return result;
    } finally {
      this.#buffer = null;
      for (const row of rows) this.#emit(row);
    }
  }

  clear(): void {
    this.#listeners.clear();
  }

  #emit(row: EventRow): void {
    for (const listener of this.#listeners) {
      try {
        listener(row);
      } catch {
        // A broken listener must not break the write that announced the event.
      }
    }
  }
}
