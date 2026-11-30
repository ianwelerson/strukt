/**
 * The Inbox ("Needs you", D7.3). Cards are what the AI (or Strukt) needs from you: questions,
 * approvals, logins, to-dos, confirmations…
 *
 * - **Holding.** Cards made during a running turn are held and released together when the
 *   turn ends, with one notification. Blocking prompts (the agent is waiting on them, like a
 *   command approval) show at once; prompts that arrive together still share one notification.
 * - **Answers resume.** Answering a blocking card resolves the agent's wait. Answering a held
 *   question after its turn ended is sent to the session as your reply.
 * - **Correcting cards replace** the card they correct.
 * - **Auto mode** ("decide for me") takes the recommendation for routine questions; never for
 *   approvals, logins, to-dos, confirmations or questions without a recommendation.
 * - **A count is how many spaces need you, not how many cards.**
 */
import type { INBOX_KINDS } from '@strukt/db';
import {
  and,
  asc,
  eq,
  inArray,
  inboxItems,
  spaces,
  type Database,
  type InboxItem,
  type Json,
} from '@strukt/db';
import { newId, StruktError } from '@strukt/shared';
import { z } from 'zod';

export type CardKind = (typeof INBOX_KINDS)[number];

export interface CardOption {
  label: string;
  description?: string;
}

/** A card as clients show it. */
export interface Card {
  id: string;
  kind: CardKind;
  spaceId: string | null;
  /** What it is, in a few words ("Run this command?", the question). */
  title: string;
  /** What to do and why, in plain words. */
  body: string;
  options: CardOption[];
  /** The recommended option's index, when there is one. */
  recommended: number | null;
  /** For approvals: what would run (the command, the file). */
  detail: string | null;
  /** For approvals: what Always allow would allow for good in this project (`pnpm install`). */
  alwaysAllow: string | null;
  /** The agent is waiting on it. */
  blocking: boolean;
  /** The provider's id for the question, matching its timeline entry. */
  ref: string | null;
  state: 'open' | 'answered' | 'dismissed';
  answer: CardAnswer | null;
  /** Answered by auto mode, not by you. */
  autoDecided: boolean;
  /**
   * What a card that isn't about a space is about, for the screen that acts on it (a workflow
   * a pull removed: `{ kind: 'workflow_removed', projectId, workflowId, name }`).
   */
  subject?: Record<string, Json>;
  createdAt: number;
}

export interface CardAnswer {
  /** Index of the chosen option. */
  choice?: number;
  /** Your own words ("Something else…", or a reply). */
  text?: string;
  /** For approvals. */
  allow?: boolean;
  /** Allowed for good: the card's `alwaysAllow` rule was saved. */
  always?: boolean;
}

export const CardAnswerInput = z.object({
  cardId: z.string().min(1),
  choice: z.number().int().min(0).max(20).optional().describe('the option to pick, counting from 0'),
  text: z.string().min(1).max(20_000).optional(),
  allow: z.boolean().optional(),
  /** With `allow`: allow the card's `alwaysAllow` rule for good in this project. */
  always: z.boolean().optional(),
});
export const CardIdInput = z.object({ cardId: z.string().min(1) });
export const InboxListInput = z.object({ spaceId: z.string().min(1).optional() }).default({});

export interface NewCard {
  kind: CardKind;
  /** The space asking; null for a card about the app or a project (`subject` says which). */
  spaceId: string | null;
  title: string;
  body?: string;
  options?: CardOption[];
  recommended?: number;
  detail?: string;
  /** For approvals: a rule Always allow may save (`pnpm install`, an MCP tool's name). */
  alwaysAllow?: string;
  /** The agent waits on it; shown at once, never held. */
  blocking?: boolean;
  /** Hold until the space's running turn ends. */
  hold?: boolean;
  /** A card this one corrects; it's dismissed. */
  replaces?: string;
  /** The provider's id for the question, echoed back with the answer. */
  ref?: string;
  /** What a card without a space is about (see `Card.subject`). */
  subject?: Record<string, Json>;
}

/** What a notification says: which spaces have something new. */
export interface InboxNotice {
  spaceIds: string[];
  cards: number;
  /** One of them is an approval or question an agent waits on (focus lets these through). */
  blocking?: boolean;
}

export interface InboxOptions {
  /** One call per batch of new cards (the app turns it into one system notification). */
  notify?: (notice: InboxNotice) => void;
  /** Called when you answer a non-blocking question: the runtime sends it as your reply. */
  onAnswered?: (card: Card) => void;
  /** A confirm card nobody waits on was answered (keep or remove a gone environment). */
  onConfirmed?: (card: Card) => void;
  /** Cards that arrive within this many ms share a notification. Default 150. */
  coalesceMs?: number;
}

/** Kinds auto mode may answer by itself. */
const AUTO_KINDS: readonly CardKind[] = ['question'];

/**
 * Questions auto mode leaves to you even with a recommendation: publishing, deleting, merging,
 * logins and anything about money or secrets. The words are the agent's, so the list matches
 * stems inside words (`unpublish`, `re-deploy`) and their usual stand-ins (`ship`, `rm`,
 * `force-push`, `2FA`, `checkout`), in the question, its explanation and the recommended
 * option with its description (D19.4).
 */
const NEVER_AUTO = new RegExp(
  [
    // Publishing and shipping.
    'publish',
    'releas',
    'deploy',
    '\\bship',
    '\\bgo ?live',
    '\\blaunch',
    'push\\w* to (prod|main|master|live)',
    'production',
    '\\bprod\\b',
    // Deleting and overwriting.
    'delet',
    'remov',
    '\\bdrop',
    'destroy',
    '\\bwipe',
    '\\berase',
    '\\bpurge',
    '\\btruncat',
    '\\brm\\b',
    'force[ -]?push',
    '--force',
    'overwrit',
    '\\breset\\b',
    '\\bunlink',
    'uninstall',
    // Merging.
    'merg',
    // Logins and secrets.
    'log ?in',
    'sign ?in',
    'sign ?up',
    'log ?on',
    'authenticat',
    'authori[sz]',
    'oauth',
    '\\b2fa\\b',
    '\\bmfa\\b',
    '\\botp\\b',
    'passw',
    'passphrase',
    'credential',
    'token',
    'secret',
    'api ?key',
    'ssh key',
    'keychain',
    'revok',
    // Money.
    '\\bpay',
    'billing',
    'invoice',
    'purchas',
    '\\bbuy',
    'checkout',
    'subscri',
    'charg',
    'refund',
    'credit card',
    '\\bcard number',
    'pricing plan',
    '\\bupgrade (the |your )?plan',
    '[$€£¥]\\s?\\d',
  ].join('|'),
  'i',
);

/** Whether auto mode may answer this question by itself. */
export function autoMayAnswer(card: Pick<NewCard, 'kind' | 'title' | 'body' | 'options' | 'recommended'>) {
  if (!AUTO_KINDS.includes(card.kind)) return false;
  if (card.recommended === undefined || (card.options?.length ?? 0) <= card.recommended) return false;
  const option = card.options?.[card.recommended];
  const words = [card.title, card.body ?? '', option?.label ?? '', option?.description ?? ''].join(' ');
  return !NEVER_AUTO.test(words);
}

type Payload = Record<string, Json>;

function toCard(row: InboxItem): Card {
  const p = row.payload as Payload;
  const rec = (row.recommendation as { index?: number } | null)?.index;
  return {
    id: row.id,
    kind: row.kind,
    spaceId: row.spaceId,
    title: row.title,
    body: typeof p.body === 'string' ? p.body : '',
    options: Array.isArray(p.options)
      ? (p.options as unknown as CardOption[])
      : // Cards from before options: a list of words ("remove", "keep").
        Array.isArray(p.choices)
        ? (p.choices as unknown[])
            .filter((c): c is string => typeof c === 'string')
            .map((c) => ({ label: c.charAt(0).toUpperCase() + c.slice(1) }) as CardOption)
        : [],
    recommended: typeof rec === 'number' ? rec : null,
    detail: typeof p.detail === 'string' ? p.detail : null,
    alwaysAllow: typeof p.alwaysAllow === 'string' ? p.alwaysAllow : null,
    blocking: p.blocking === true,
    ref: typeof p.ref === 'string' ? p.ref : null,
    state: row.state,
    answer: (p.answer as CardAnswer | undefined) ?? null,
    autoDecided: p.autoDecided === true,
    ...(p.subject && typeof p.subject === 'object' && !Array.isArray(p.subject)
      ? { subject: p.subject as Record<string, Json> }
      : {}),
    createdAt: row.createdAt,
  };
}

export function createInbox(database: Database, options: InboxOptions = {}) {
  const { db, events } = database;
  const waiters = new Map<string, (answer: CardAnswer | null) => void>();
  const coalesceMs = options.coalesceMs ?? 150;
  let pending: {
    spaceIds: Set<string>;
    cards: number;
    blocking: boolean;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  function announce(spaceIds: (string | null)[], cards: number, blocking = false) {
    if (!cards || !options.notify) return;
    if (!pending) {
      pending = {
        spaceIds: new Set(),
        cards: 0,
        blocking: false,
        timer: setTimeout(flush, coalesceMs),
      };
      pending.timer.unref?.();
    }
    for (const s of spaceIds) if (s) pending.spaceIds.add(s);
    pending.cards += cards;
    if (blocking) pending.blocking = true;
  }

  /** Sends the pending notification now. */
  function flush() {
    const p = pending;
    if (!p) return;
    clearTimeout(p.timer);
    pending = null;
    options.notify?.({
      spaceIds: [...p.spaceIds],
      cards: p.cards,
      ...(p.blocking ? { blocking: true } : {}),
    });
  }

  function row(id: string): InboxItem {
    const r = db.select().from(inboxItems).where(eq(inboxItems.id, id)).get();
    if (!r) throw new StruktError('NOT_FOUND', 'That card is gone.');
    return r;
  }

  function update(id: string, patch: { state?: InboxItem['state']; payload?: Payload }) {
    db.update(inboxItems)
      .set({ ...patch, updatedAt: Date.now() })
      .where(eq(inboxItems.id, id))
      .run();
  }

  function settle(
    id: string,
    state: 'answered' | 'dismissed',
    answer: CardAnswer | null,
    extra: Payload = {},
  ) {
    const r = row(id);
    if (r.state !== 'open') throw new StruktError('CONFLICT', 'That card was already answered.');
    const payload: Payload = { ...(r.payload as Payload), ...extra, held: false };
    if (answer) payload.answer = answer as unknown as Json;
    update(id, { state, payload });
    events.append({
      type: `inbox.${state}`,
      subjectType: 'inbox',
      subjectId: id,
      data: { spaceId: r.spaceId },
    });
    const card = toCard(row(id));
    const wake = waiters.get(id);
    waiters.delete(id);
    if (wake) wake(state === 'answered' ? answer : null);
    else if (state === 'answered' && card.kind === 'question' && !card.blocking && !card.autoDecided)
      options.onAnswered?.(card);
    else if (state === 'answered' && card.kind === 'confirm') options.onConfirmed?.(card);
    return card;
  }

  const decideModeOf = (spaceId: string | null) =>
    spaceId === null
      ? 'ask'
      : (db.select({ m: spaces.decideMode }).from(spaces).where(eq(spaces.id, spaceId)).get()?.m ?? 'ask');

  const visible = (r: InboxItem) => r.state === 'open' && (r.payload as Payload).held !== true;

  const inbox = {
    /** Sends a pending notification at once (before the daemon stops). */
    flush,

    /** Adds a card. Returns it as stored (it may already be answered by auto mode). */
    add(card: NewCard): Card {
      const id = newId('card');
      const blocking = card.blocking === true;
      const held = !blocking && card.hold === true;
      const payload: Payload = {
        body: card.body ?? '',
        options: (card.options ?? []) as unknown as Json,
        blocking,
        held,
        ...(card.detail ? { detail: card.detail } : {}),
        ...(card.alwaysAllow ? { alwaysAllow: card.alwaysAllow } : {}),
        ...(card.ref ? { ref: card.ref } : {}),
        ...(card.subject ? { subject: card.subject } : {}),
      };
      database.transaction(() => {
        if (card.replaces) {
          const old = db.select().from(inboxItems).where(eq(inboxItems.id, card.replaces)).get();
          if (old?.state === 'open')
            update(old.id, { state: 'dismissed', payload: { ...(old.payload as Payload), replacedBy: id } });
        }
        db.insert(inboxItems)
          .values({
            id,
            kind: card.kind,
            spaceId: card.spaceId,
            title: card.title,
            payload,
            recommendation: card.recommended !== undefined ? { index: card.recommended } : null,
          })
          .run();
      });
      events.append({
        type: 'inbox.added',
        subjectType: 'inbox',
        subjectId: id,
        data: { spaceId: card.spaceId, kind: card.kind },
      });
      // Decide for me: routine questions with a recommendation answer themselves.
      if (autoMayAnswer(card) && decideModeOf(card.spaceId) === 'auto')
        return settle(id, 'answered', { choice: card.recommended! }, { autoDecided: true });
      if (!held) announce([card.spaceId], 1, blocking);
      return toCard(row(id));
    },

    /** Shows a space's held cards, with one notification for all of them. */
    release(spaceId: string): Card[] {
      const held = db
        .select()
        .from(inboxItems)
        .where(and(eq(inboxItems.spaceId, spaceId), eq(inboxItems.state, 'open')))
        .all()
        .filter((r) => (r.payload as Payload).held === true);
      for (const r of held) update(r.id, { payload: { ...(r.payload as Payload), held: false } });
      announce([spaceId], held.length);
      return held.map((r) => toCard(row(r.id)));
    },

    /** Waits for your answer to a card (null when it was dismissed or the wait was cancelled). */
    wait(cardId: string, signal?: AbortSignal): Promise<CardAnswer | null> {
      const card = toCard(row(cardId));
      if (card.state !== 'open') return Promise.resolve(card.answer);
      return new Promise((resolve) => {
        waiters.set(cardId, resolve);
        signal?.addEventListener(
          'abort',
          () => {
            if (waiters.get(cardId) !== resolve) return;
            waiters.delete(cardId);
            if (row(cardId).state === 'open')
              update(cardId, {
                state: 'dismissed',
                payload: { ...(row(cardId).payload as Payload), cancelled: true },
              });
            resolve(null);
          },
          { once: true },
        );
      });
    },

    answer(input: z.input<typeof CardAnswerInput>): Card {
      const { cardId, ...answer } = CardAnswerInput.parse(input);
      const card = toCard(row(cardId));
      if (card.kind === 'approval' && answer.allow === undefined)
        throw new StruktError('INVALID_INPUT', 'Say whether to allow it.');
      if (answer.always && (answer.allow !== true || !card.alwaysAllow))
        throw new StruktError('INVALID_INPUT', 'This card has nothing to allow for good.');
      if (card.kind === 'question' && answer.choice === undefined && !answer.text)
        throw new StruktError('INVALID_INPUT', 'Pick an option or write an answer.');
      if (answer.choice !== undefined && answer.choice >= Math.max(card.options.length, 1))
        throw new StruktError('INVALID_INPUT', 'That option is not on the card.');
      return settle(cardId, 'answered', answer);
    },

    /** Dismissing a question takes its recommendation; anything else is just closed. */
    dismiss(input: z.input<typeof CardIdInput>): Card {
      const { cardId } = CardIdInput.parse(input);
      const card = toCard(row(cardId));
      if (card.kind === 'question' && card.recommended !== null)
        return settle(cardId, 'answered', { choice: card.recommended }, { dismissed: true });
      if (card.kind === 'approval') return settle(cardId, 'answered', { allow: false }, { dismissed: true });
      return settle(cardId, 'dismissed', null);
    },

    get: (cardId: string): Card => toCard(row(cardId)),

    /** Open cards you can see, oldest first; held ones wait for their turn to end. */
    list(input: z.input<typeof InboxListInput> = {}): Card[] {
      const { spaceId } = InboxListInput.parse(input);
      const where = [eq(inboxItems.state, 'open')];
      if (spaceId) where.push(eq(inboxItems.spaceId, spaceId));
      return db
        .select()
        .from(inboxItems)
        .where(and(...where))
        .orderBy(asc(inboxItems.createdAt))
        .all()
        .filter(visible)
        .map(toCard);
    },

    /** What auto mode decided in a space: "question: answer", oldest first (for the wrap-up). */
    decisions(spaceId: string): string[] {
      return inbox
        .forSpace(spaceId)
        .filter((c) => c.autoDecided)
        .map((c) => `${c.title}: ${c.options[c.answer?.choice ?? -1]?.label ?? ''}`);
    },

    /** Every card of a space, any state (for its timeline). */
    forSpace(spaceId: string): Card[] {
      return db
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.spaceId, spaceId))
        .orderBy(asc(inboxItems.createdAt))
        .all()
        .filter((r) => (r.payload as Payload).held !== true)
        .map(toCard);
    },

    /** The Needs you count: spaces asking, not cards. */
    needsYou(): { spaces: number; cards: number; bySpace: Record<string, number> } {
      const open = db.select().from(inboxItems).where(eq(inboxItems.state, 'open')).all().filter(visible);
      const bySpace: Record<string, number> = {};
      for (const r of open) if (r.spaceId) bySpace[r.spaceId] = (bySpace[r.spaceId] ?? 0) + 1;
      return { spaces: Object.keys(bySpace).length, cards: open.length, bySpace };
    },

    /**
     * Closes the open cards about a project that isn't there any more (a removed workflow's card
     * after the project is removed). Cards of its spaces go with the spaces.
     */
    closeForProject(projectId: string): number {
      const open = db
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.state, 'open'))
        .all()
        .filter((r) => {
          const subject = (r.payload as Payload).subject;
          return (
            typeof subject === 'object' &&
            subject !== null &&
            !Array.isArray(subject) &&
            subject.projectId === projectId
          );
        });
      for (const r of open) settle(r.id, 'dismissed', null, { projectRemoved: true });
      return open.length;
    },

    /**
     * After a restart nothing waits on blocking cards any more: their turns are gone. They're
     * closed so they don't ask for an answer that would go nowhere.
     */
    closeOrphans(): number {
      const open = db
        .select()
        .from(inboxItems)
        .where(inArray(inboxItems.state, ['open']))
        .all()
        .filter((r) => (r.payload as Payload).blocking === true && !waiters.has(r.id));
      for (const r of open)
        update(r.id, { state: 'dismissed', payload: { ...(r.payload as Payload), orphaned: true } });
      return open.length;
    },
  };
  return inbox;
}
export type InboxService = ReturnType<typeof createInbox>;
