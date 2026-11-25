/**
 * Usage limits (D16.5). When a provider says a limit stopped a turn, that provider's work
 * waits: your messages and the space's own "carry on" are held, and go by themselves once the
 * limit resets. You can carry on now instead (after upgrading, or when it was lifted).
 *
 * - **Limited plans** report when the limit resets: Strukt waits until then (plus a moment).
 * - **Unlimited plans** (billed per use) only meet short rate limits, such as an HTTP 429:
 *   Strukt retries after a growing pause (1, 2, 5, then 10 minutes), never sooner than a reset
 *   the provider named, and doesn't ask you.
 * - A limit with no reset time on a plan that has limits is tried again every 15 minutes.
 *
 * "Stay awake while a usage limit resets" keeps the Mac awake while work waits for a reset.
 */
import { and, desc, eq, isNull, usageLimits, type Database, type UsageLimitRow } from '@strukt/db';
import type { UsagePlan } from '@strukt/providers';
import { newId } from '@strukt/shared';
import { z } from 'zod';

export const CarryOnInput = z.object({ provider: z.string().min(1).max(64) }).strict();

/** Waited after a reset time, so the provider has really reset. */
const AFTER_RESET_MS = 30_000;
const UNLIMITED_BACKOFF_MS = [60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000];
const LIMITED_RETRY_MS = 15 * 60_000;

export interface UsageLimit {
  id: string;
  provider: string;
  limit: string;
  message: string;
  /** When the provider said it resets. */
  resetsAt: number | null;
  /** When work for this provider goes again by itself. */
  retryAt: number;
  /** The provider bills per use: short waits, no questions. */
  unlimited: boolean;
  since: number;
}

export interface LimitHold {
  provider: string;
  limit: string;
  until: number;
  resetsAt: number | null;
  unlimited: boolean;
}

export interface LimitsDeps {
  database: Database;
  /** The provider's plan, when it can tell. */
  plan: (provider: string) => UsagePlan | undefined;
  now?: () => number;
}

export type LimitListener = (provider: string, limit: UsageLimit | null) => void;

export function createLimits(deps: LimitsDeps) {
  const { db, events } = deps.database;
  const now = deps.now ?? Date.now;
  const listeners = new Set<LimitListener>();

  const unlimited = (provider: string) => deps.plan(provider)?.limited === false;
  const toLimit = (r: UsageLimitRow): UsageLimit => ({
    id: r.id,
    provider: r.provider,
    limit: r.limit,
    message: r.message,
    resetsAt: r.resetsAt,
    retryAt: r.retryAt,
    unlimited: unlimited(r.provider),
    since: r.createdAt,
  });
  const activeRow = (provider: string) =>
    db
      .select()
      .from(usageLimits)
      .where(and(eq(usageLimits.provider, provider), isNull(usageLimits.clearedAt)))
      .orderBy(desc(usageLimits.createdAt))
      .get();

  function clear(provider: string, by: 'reset' | 'carry_on' | 'ok'): boolean {
    const row = activeRow(provider);
    if (!row) return false;
    db.update(usageLimits)
      .set({ clearedAt: now(), clearedBy: by, updatedAt: now() })
      .where(eq(usageLimits.id, row.id))
      .run();
    events.append({ type: 'usage.limit_cleared', data: { provider, limit: row.limit, by } });
    for (const fn of listeners) fn(provider, null);
    return true;
  }

  return {
    /** A limit stopped a turn. A second report of the same limit moves its retry time. */
    record(provider: string, reported: { limit: string; resetsAt?: number; message?: string }): UsageLimit {
      const at = now();
      const existing = activeRow(provider);
      const perUse = unlimited(provider);
      // Billed per use: always the growing pause, never sooner than a reported reset.
      const tries = (existing?.tries ?? 0) + (perUse || !reported.resetsAt ? 1 : 0);
      const retryAt = perUse
        ? Math.max(
            at + UNLIMITED_BACKOFF_MS[Math.min(tries - 1, UNLIMITED_BACKOFF_MS.length - 1)]!,
            reported.resetsAt ?? 0,
          )
        : reported.resetsAt
          ? Math.max(reported.resetsAt, at) + AFTER_RESET_MS
          : at + LIMITED_RETRY_MS;
      const values = {
        limit: reported.limit,
        resetsAt: reported.resetsAt ?? null,
        retryAt,
        tries,
        message: (reported.message ?? '').slice(0, 500),
        updatedAt: at,
      };
      const row = existing
        ? db.update(usageLimits).set(values).where(eq(usageLimits.id, existing.id)).returning().get()
        : db
            .insert(usageLimits)
            .values({ id: newId('lim'), provider, createdAt: at, ...values })
            .returning()
            .get();
      if (!existing)
        events.append({
          type: 'usage.limit_reached',
          data: { provider, limit: row.limit, resetsAt: row.resetsAt, retryAt },
        });
      const limit = toLimit(row);
      for (const fn of listeners) fn(provider, limit);
      return limit;
    },

    /** What holds a provider's turns right now, if anything. */
    hold(provider: string): LimitHold | null {
      const row = activeRow(provider);
      if (!row || row.retryAt <= now()) return null;
      return {
        provider,
        limit: row.limit,
        until: row.retryAt,
        resetsAt: row.resetsAt,
        unlimited: unlimited(provider),
      };
    },

    /** Limits still in force. */
    list(): UsageLimit[] {
      return db.select().from(usageLimits).where(isNull(usageLimits.clearedAt)).all().map(toLimit);
    },

    /** Clears limits whose time came (the engine, every few seconds). Returns the providers. */
    tick(): string[] {
      const due = db
        .select()
        .from(usageLimits)
        .where(isNull(usageLimits.clearedAt))
        .all()
        .filter((r) => r.retryAt <= now());
      for (const r of due) clear(r.provider, 'reset');
      return due.map((r) => r.provider);
    },

    /** Carry on now: the provider's held work goes at once. */
    carryOn(input: z.input<typeof CarryOnInput>): { cleared: boolean } {
      return { cleared: clear(CarryOnInput.parse(input).provider, 'carry_on') };
    },

    /** A turn worked: any limit on its provider is over. */
    ok(provider: string): void {
      if (activeRow(provider)) clear(provider, 'ok');
    },

    onChange(fn: LimitListener): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
export type LimitsService = ReturnType<typeof createLimits>;
