/**
 * The Outbox (D16.3). External actions you ask for while offline (pushes, draft PRs, mark
 * ready, comments, status moves, posted reviews, re-requests) wait here instead of failing.
 * Coming back online changes nothing here: an item leaves only through `send`, which only your
 * Send button (after its usual confirmation) or the CLI calls.
 *
 * Nothing goes twice:
 * - the same action asked for again (same `key`) waits once, with the newest details;
 * - Send claims the item (`waiting` → `sending`) in one statement, so a second Send finds it
 *   taken; a sent item stays sent;
 * - an item Strukt was sending when it stopped is `unsure` and needs Send again, after you
 *   check the host.
 */
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  or,
  outbox,
  type Database,
  type Json,
  type OutboxKind,
  type OutboxRow,
  type OutboxState,
} from '@strukt/db';
import { newId, StruktError } from '@strukt/shared';
import { z } from 'zod';

export const OutboxIdInput = z.object({ id: z.string().min(1).max(64) }).strict();
export const SendOutboxInput = z
  .object({
    id: z.string().min(1).max(64),
    /** Needed for an item that may have gone already (`unsure`) or that the host refused. */
    again: z.boolean().default(false),
  })
  .strict();
export const ListOutboxInput = z
  .object({ spaceId: z.string().min(1).max(64).optional(), sent: z.boolean().default(true) })
  .default({ sent: true });

/** An Outbox item as clients show it. */
export interface OutboxItem {
  id: string;
  kind: OutboxKind;
  spaceId: string | null;
  title: string;
  detail: string;
  state: OutboxState;
  attempts: number;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  sentAt: number | null;
  /** What Send needs: `send`, or `again` for one that may have gone or was refused. */
  action: 'send' | 'again' | null;
}

export interface HoldInput {
  kind: OutboxKind;
  /** The same key waits once (`open_pr:<space>`). */
  key: string;
  spaceId?: string | null;
  title: string;
  detail?: string;
  payload: Record<string, Json>;
}

/** Sends one item: runs the action for real. Throws when the host refuses or can't be reached. */
export type OutboxSender = (payload: Record<string, Json>, item: OutboxItem) => Promise<void>;

/** Sent items stay listed this long. */
const SENT_SHOWN_MS = 24 * 60 * 60_000;
const OPEN: OutboxState[] = ['waiting', 'failed', 'unsure'];

function toItem(row: OutboxRow): OutboxItem {
  return {
    id: row.id,
    kind: row.kind,
    spaceId: row.spaceId,
    title: row.title,
    detail: row.detail,
    state: row.state,
    attempts: row.attempts,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    sentAt: row.sentAt,
    action:
      row.state === 'waiting' ? 'send' : row.state === 'failed' || row.state === 'unsure' ? 'again' : null,
  };
}

export interface OutboxDeps {
  database: Database;
  /** Offline right now: Send waits for the connection. */
  offline: () => boolean;
  now?: () => number;
}

export function createOutbox(deps: OutboxDeps) {
  const { database } = deps;
  const { db, events } = database;
  const now = deps.now ?? Date.now;
  const senders = new Map<OutboxKind, OutboxSender>();

  // Strukt stopped while sending these: they may have gone. Ask before sending again.
  db.update(outbox)
    .set({ state: 'unsure', lastError: 'Strukt stopped while sending this. Check the host first.' })
    .where(eq(outbox.state, 'sending'))
    .run();

  const row = (id: string): OutboxRow => {
    const r = db.select().from(outbox).where(eq(outbox.id, id)).get();
    if (!r) throw new StruktError('NOT_FOUND', "That isn't in the Outbox.");
    return r;
  };

  function hold(input: HoldInput): OutboxItem {
    return database.transaction(() => {
      const existing = db
        .select()
        .from(outbox)
        .where(and(eq(outbox.key, input.key), inArray(outbox.state, [...OPEN, 'sending'])))
        .get();
      if (existing) {
        // Asked again: one item, with what you asked for last. One being sent is left alone.
        if (existing.state === 'sending') return toItem(existing);
        const updated = db
          .update(outbox)
          .set({
            title: input.title,
            detail: input.detail ?? '',
            payload: input.payload,
            state: existing.state === 'unsure' ? 'unsure' : 'waiting',
            updatedAt: now(),
          })
          .where(eq(outbox.id, existing.id))
          .returning()
          .get();
        return toItem(updated);
      }
      const made = db
        .insert(outbox)
        .values({
          id: newId('out'),
          kind: input.kind,
          key: input.key,
          spaceId: input.spaceId ?? null,
          title: input.title,
          detail: input.detail ?? '',
          payload: input.payload,
          createdAt: now(),
          updatedAt: now(),
        })
        .returning()
        .get();
      events.append({
        type: 'outbox.held',
        ...(made.spaceId ? { subjectType: 'space', subjectId: made.spaceId } : {}),
        data: { id: made.id, kind: made.kind, title: made.title },
      });
      return toItem(made);
    });
  }

  return {
    hold,

    /** Each kind's sender, registered by the service that owns the action. */
    register(kind: OutboxKind, sender: OutboxSender): void {
      senders.set(kind, sender);
    },

    /** What waits (and what was sent in the last day), newest first. */
    list(input: z.input<typeof ListOutboxInput> = {}): OutboxItem[] {
      const { spaceId, sent } = ListOutboxInput.parse(input);
      const states = or(
        inArray(outbox.state, [...OPEN, 'sending']),
        ...(sent ? [and(eq(outbox.state, 'sent'), gte(outbox.updatedAt, now() - SENT_SHOWN_MS))] : []),
      );
      return db
        .select()
        .from(outbox)
        .where(spaceId ? and(states, eq(outbox.spaceId, spaceId)) : states)
        .orderBy(desc(outbox.createdAt))
        .all()
        .map(toItem);
    },

    /** Items waiting for your Send (or Send again). */
    count(): number {
      return db.select({ id: outbox.id }).from(outbox).where(inArray(outbox.state, OPEN)).all().length;
    },

    get: (id: string): OutboxItem => toItem(row(id)),

    /**
     * Sends one item now, after you confirmed it. Never called by Strukt itself. Resolves with
     * the item: `sent`, back to `waiting` when the connection dropped again, or `failed` with
     * what the host said.
     */
    async send(input: z.input<typeof SendOutboxInput>): Promise<OutboxItem> {
      const { id, again } = SendOutboxInput.parse(input);
      const current = row(id);
      if (current.state === 'sent') return toItem(current);
      if (current.state === 'discarded') throw new StruktError('CONFLICT', 'That was discarded.');
      if (current.state === 'sending') throw new StruktError('CONFLICT', "It's being sent right now.");
      if (current.state !== 'waiting' && !again)
        throw new StruktError(
          'CONFLICT',
          current.state === 'unsure'
            ? 'This may have gone already. Check the host, then use Send again.'
            : 'The host refused this before. Use Send again to try once more.',
        );
      if (deps.offline())
        throw new StruktError('UNAVAILABLE', "You're still offline. Send it when the connection is back.");
      const sender = senders.get(current.kind);
      if (!sender)
        throw new StruktError('CONFLICT', `Strukt can't send ${current.kind.replace(/_/g, ' ')} yet.`);
      const claimed = db
        .update(outbox)
        .set({ state: 'sending', attempts: current.attempts + 1, updatedAt: now() })
        .where(and(eq(outbox.id, id), eq(outbox.state, current.state)))
        .run();
      if (claimed.changes !== 1) throw new StruktError('CONFLICT', "It's being sent right now.");
      try {
        await sender(current.payload, toItem({ ...current, state: 'sending' }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const dropped = deps.offline() || (error instanceof StruktError && error.details?.offline === true);
        const back = db
          .update(outbox)
          .set({ state: dropped ? 'waiting' : 'failed', lastError: message, updatedAt: now() })
          .where(eq(outbox.id, id))
          .returning()
          .get();
        events.append({
          type: 'outbox.failed',
          ...(back.spaceId ? { subjectType: 'space', subjectId: back.spaceId } : {}),
          data: { id, kind: back.kind, error: message, waiting: dropped },
        });
        return toItem(back);
      }
      const sent = db
        .update(outbox)
        .set({ state: 'sent', sentAt: now(), lastError: null, updatedAt: now() })
        .where(eq(outbox.id, id))
        .returning()
        .get();
      events.append({
        type: 'outbox.sent',
        ...(sent.spaceId ? { subjectType: 'space', subjectId: sent.spaceId } : {}),
        data: { id, kind: sent.kind, title: sent.title },
      });
      return toItem(sent);
    },

    /** Drops an item without sending it. */
    discard(input: z.input<typeof OutboxIdInput>): OutboxItem {
      const { id } = OutboxIdInput.parse(input);
      const current = row(id);
      if (!OPEN.includes(current.state))
        throw new StruktError(
          'CONFLICT',
          current.state === 'sent' ? 'That was sent already.' : 'That is being sent.',
        );
      const done = db
        .update(outbox)
        .set({ state: 'discarded', updatedAt: now() })
        .where(and(eq(outbox.id, id), inArray(outbox.state, OPEN)))
        .returning()
        .get();
      if (!done) throw new StruktError('CONFLICT', 'That is being sent.');
      events.append({
        type: 'outbox.discarded',
        ...(done.spaceId ? { subjectType: 'space', subjectId: done.spaceId } : {}),
        data: { id, kind: done.kind },
      });
      return toItem(done);
    },

    /** An action that should wait already does (by key), so it isn't held twice. */
    waiting(key: string): OutboxItem | null {
      const r = db
        .select()
        .from(outbox)
        .where(and(eq(outbox.key, key), inArray(outbox.state, [...OPEN, 'sending'])))
        .get();
      return r ? toItem(r) : null;
    },
  };
}
export type OutboxService = ReturnType<typeof createOutbox>;
