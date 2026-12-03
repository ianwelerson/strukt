/**
 * Today (ADR 0078): one service over the day model. It reads what Strukt already holds (cards,
 * spaces, tracker items, the queue, pull requests, review requests, the event log, cached
 * calendar events) and keeps only what can't be computed: snoozes, the day's plan, meeting
 * links and notes, and standups.
 */
import {
  and,
  asc,
  codeReviews,
  dayPlans,
  desc,
  eq,
  inArray,
  inboxItems,
  isNotNull,
  lt,
  meetingLinks,
  meetingNotes,
  pullRequests,
  queueItems,
  spaces,
  standups,
  todayItemState,
  workItems,
  type Database,
  type Json,
} from '@strukt/db';
import type { CalendarEvent } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';
import { buildBrief, briefText, type DayBrief } from './brief';
import { freeBlocks, freeMinutes, type FreeBlock } from './blocks';
import type { CalendarSync } from './calendar';
import { todaySettingsFrom, type TodaySettings } from './config';
import { buildItems, type ItemInputs, type ItemState, type TodayItem } from './items';
import { linkMeeting, meetingKey, meetingRef, nextMeeting, type MeetingLink } from './meetings';
import { actionItemsPrompt, draftsFromAnswer, draftsFromNotes, mergeDrafts, type TicketDraft } from './notes';
import { DIGEST_EVENTS, summarize } from './overnight';
import { calendarName, setupCards, type SetupCard } from './setup';
import {
  changeEntry,
  planDifference,
  planStatus,
  proposePlan,
  pruneEntries,
  type DayPlan,
  type PlanEntry,
} from './plan';
import {
  acceptPolish,
  formatStandup,
  polishPrompt,
  standupFacts,
  type StandupFormat,
  type StandupLine,
} from './standup';
import { atLocal, dayRange, localDate, nextDate, previousWorkDay, workDaySet, type TodayClock } from './time';

export const SnoozeInput = z
  .object({
    key: z.string().min(1).max(600),
    until: z.number().int().positive().optional(),
    minutes: z
      .number()
      .int()
      .min(5)
      .max(7 * 24 * 60)
      .optional(),
  })
  .strict();
export const DismissInput = z.object({ key: z.string().min(1).max(600) }).strict();
export const ApprovePlanInput = z
  .object({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .strict();
export const ChangePlanInput = z
  .object({
    entryId: z.string().min(1).max(700),
    at: z.number().int().positive().optional(),
    minutes: z.number().int().min(5).max(480).optional(),
    remove: z.boolean().optional(),
  })
  .strict();
export const MeetingInput = z.object({ uid: z.string().min(1).max(700) }).strict();
export const MeetingLinkInput = z
  .object({
    uid: z.string().min(1).max(700),
    ref: z.string().min(1).max(600),
    remove: z.boolean().optional(),
  })
  .strict();
export const SaveNotesInput = z
  .object({ uid: z.string().min(1).max(700), text: z.string().max(50_000) })
  .strict();
export const DraftInput = z
  .object({
    uid: z.string().min(1).max(700),
    draftId: z.string().min(1).max(64),
    title: z.string().trim().min(1).max(200).optional(),
    projectId: z.string().min(1).max(64).optional(),
  })
  .strict();
export const StandupInput = z.object({ format: z.enum(['plain', 'markdown', 'chat']).optional() }).strict();
export const PickNextInput = z.object({ ref: z.string().min(1).max(600).nullable() }).strict();

export interface TodayDeps {
  database: Database;
  /** The settings values (`today.*` keys). */
  settings: () => Record<string, unknown>;
  clock: TodayClock;
  calendar: CalendarSync;
  /** Agents the governor expects room for now (read only). */
  freeSlots: () => number;
  /** Key prefixes of connected tracker teams. */
  teams: () => string[];
  /** Today is on. */
  enabled: () => boolean;
  online: () => boolean;
  /** What holds the next queued start back, if anything (the queue runner's). */
  heldBy?: () => string | null;
  /** A small model call, only used with Write with AI on. */
  smallModel?: (prompt: string) => Promise<string>;
  /** Creates a ticket in a tracker. Offline, the service holds it in the Outbox instead. */
  createTicket?: (draft: {
    title: string;
    body: string;
    projectId?: string;
  }) => Promise<{ key: string; url?: string }>;
  /** Holds an action in the Outbox. */
  hold?: (input: {
    kind: 'create_ticket';
    key: string;
    title: string;
    detail?: string;
    payload: Record<string, Json>;
  }) => void;
}

/** One minute: the brief is rebuilt at most this often after a change. */
const BRIEF_TTL_MS = 60_000;
const ITEM_STATE_KEEP_MS = 14 * 86_400_000;
const PLANS_KEEP_DAYS = 30;
const STANDUPS_KEEP_DAYS = 30;

export interface TodayView {
  enabled: boolean;
  date: string;
  brief: DayBrief;
  plan: (DayPlan & { difference?: string[]; held?: { entryId: string; reason: string }[] }) | null;
  blocks: FreeBlock[];
  next?: { uid: string; title: string; start: number; end: number; joinUrl?: string; links: MeetingLink[] };
  calendars: number;
  /** The engine's clock when the view was read, so a window counts down on the same clock. */
  now: number;
  /** Where the calendar comes from and when it last synced. */
  calendar: { name?: string; syncedAt?: number; error?: string };
  /** What Today needs that isn't set up, minus the cards you hid. */
  setup: SetupCard[];
  /** Past End the day's time on a work day: Home offers to end it. */
  evening: boolean;
}

export function createToday(deps: TodayDeps) {
  const { database } = deps;
  const { db, events } = database;
  let briefCache: { date: string; at: number; seq: number; brief: DayBrief } | null = null;
  /** Held starts already recorded, so `today.start_held` is written once per entry. */
  const heldRecorded = new Set<string>();

  const settings = (): TodaySettings => todaySettingsFrom(deps.settings());
  const zone = () => deps.clock.zone();
  const today = () => localDate(deps.clock.now(), zone());

  function itemState(): Map<string, ItemState> {
    return new Map(
      db
        .select()
        .from(todayItemState)
        .all()
        .map((r) => [r.key, { snoozedUntil: r.snoozedUntil, dismissedAt: r.dismissedAt }]),
    );
  }

  function inputs(): ItemInputs {
    const cardRows = db.select().from(inboxItems).where(eq(inboxItems.state, 'open')).all();
    const spaceRows = db
      .select({
        id: spaces.id,
        title: spaces.title,
        status: spaces.status,
        projectId: spaces.projectId,
        branch: spaces.branch,
        ticket: spaces.ticket,
        updatedAt: spaces.updatedAt,
        kind: spaces.kind,
      })
      .from(spaces)
      .where(
        inArray(spaces.status, [
          'new',
          'setting_up',
          'ready',
          'blocked',
          'working',
          'waiting',
          'paused',
          'in_review',
        ]),
      )
      .all()
      .filter((s) => s.kind !== 'config');
    const workRows = db.select().from(workItems).where(eq(workItems.assigned, true)).all();
    const queueRows = db
      .select()
      .from(queueItems)
      .where(eq(queueItems.status, 'queued'))
      .orderBy(asc(queueItems.position))
      .all();
    const prRows = db.select().from(pullRequests).where(eq(pullRequests.state, 'open')).all();
    const reviewRows = db
      .select()
      .from(codeReviews)
      .where(
        and(eq(codeReviews.requested, true), eq(codeReviews.hidden, false), eq(codeReviews.state, 'open')),
      )
      .all();
    return {
      cards: cardRows.map((c) => ({
        id: c.id,
        kind: c.kind,
        spaceId: c.spaceId,
        title: c.title,
        blocking: c.payload.blocking === true,
        createdAt: c.createdAt,
      })),
      spaces: spaceRows.map((s) => ({
        id: s.id,
        title: s.title,
        status: s.status,
        projectId: s.projectId,
        branch: s.branch,
        ticket: s.ticket?.key ?? null,
        updatedAt: s.updatedAt,
      })),
      workItems: workRows.map((w) => ({
        id: w.id,
        key: w.key,
        title: w.title,
        url: w.url,
        projectId: w.projectId,
        statusType: w.statusType,
        spaceId: w.spaceId,
        updatedAt: w.itemUpdatedAt,
      })),
      queue: queueRows.map((q) => ({
        id: q.id,
        title: q.title,
        projectId: q.projectId,
        workItemKey: q.workItem?.key ?? null,
        createdAt: q.createdAt,
        updatedAt: q.updatedAt,
      })),
      prs: [
        ...prRows.map((p) => {
          const checks = (p.data.checks as { items?: { state?: string }[] } | undefined)?.items ?? [];
          return {
            url: p.url,
            number: p.number,
            repo: `${p.owner}/${p.name}`,
            title: p.title,
            branch: p.head,
            mine: true,
            reviewRequested: false,
            checks: checks.some((c) => c.state === 'failing') ? ('failing' as const) : null,
            spaceId: p.spaceId,
            updatedAt: p.updatedAt,
          };
        }),
        ...reviewRows.map((r) => ({
          url: r.url,
          number: r.number,
          repo: `${r.owner}/${r.name}`,
          title: r.title,
          branch: r.head,
          mine: false,
          reviewRequested: true,
          checks: null,
          projectId: r.projectId,
          updatedAt: r.updatedAt,
          since: r.createdAt,
        })),
      ],
    };
  }

  function items(): TodayItem[] {
    return buildItems(inputs(), itemState(), deps.clock.now());
  }

  function eventsOn(date: string): CalendarEvent[] {
    return deps.calendar.events(dayRange(date, zone()));
  }

  function linksFor(e: CalendarEvent): MeetingLink[] {
    const added = db
      .select()
      .from(meetingLinks)
      .where(eq(meetingLinks.meetingKey, meetingKey(e)))
      .all();
    const open = inputs().spaces;
    return linkMeeting(e, { teams: deps.teams(), spaces: open, added });
  }

  function seed(date: string): { ref: string; title: string } | undefined {
    // The last pick before today, from the last two weeks (a Friday's pick shows on Monday).
    const row = db
      .select()
      .from(standups)
      .where(and(lt(standups.date, date), isNotNull(standups.nextRef)))
      .orderBy(desc(standups.date))
      .get();
    if (!row?.nextRef || row.date < nextDate(date, -14)) return undefined;
    const item = items().find((i) => i.key === row.nextRef);
    return { ref: row.nextRef, title: item?.title ?? row.nextRef };
  }

  function overnight(date: string): string | null {
    const s = settings();
    const prev = previousWorkDay(date, workDaySet(s.workDays)) ?? nextDate(date, -1);
    const since = atLocal(prev, s.workEnd, zone());
    const rows = events.list({ types: DIGEST_EVENTS, limit: 2000 }).filter((e) => e.at >= since);
    const titles = new Map(
      db
        .select({ id: spaces.id, title: spaces.title })
        .from(spaces)
        .all()
        .map((x) => [x.id, x.title]),
    );
    return summarize(rows, (id) => titles.get(id) ?? null, undefined, { short: true }).text;
  }

  function brief(force = false): DayBrief {
    const date = today();
    const now = deps.clock.now();
    const seq = events.lastSeq();
    if (
      !force &&
      briefCache &&
      briefCache.date === date &&
      (briefCache.seq === seq || now - briefCache.at < BRIEF_TTL_MS)
    )
      return briefCache.brief;
    const all = items();
    const syncedAt = deps.calendar.syncedAt();
    const b = buildBrief({
      date,
      zone: zone(),
      now,
      settings: settings(),
      events: eventsOn(date),
      items: all,
      links: linksFor,
      overnight: overnight(date),
      ...(seed(date) ? { seed: seed(date)! } : {}),
      ...(syncedAt !== undefined ? { calendarSyncedAt: syncedAt } : {}),
      offline: !deps.online(),
      noCalendar: !deps.calendar.list().some((c) => c.enabled),
    });
    const first = !briefCache || briefCache.date !== date;
    briefCache = { date, at: now, seq, brief: b };
    if (first && deps.enabled())
      events.append({ type: 'today.brief_ready', data: { items: b.itemCount, meetings: b.meetings.length } });
    return b;
  }

  // Plans ------------------------------------------------------------------------------------

  const readPlan = (date: string): DayPlan | null => {
    const r = db.select().from(dayPlans).where(eq(dayPlans.date, date)).get();
    if (!r) return null;
    return {
      date: r.date,
      status: r.status,
      entries: r.entries as unknown as PlanEntry[],
      basedOn: r.basedOn,
      ...(r.approvedAt ? { approvedAt: r.approvedAt } : {}),
    };
  };
  const writePlan = (p: DayPlan) => {
    const values = {
      status: p.status,
      entries: p.entries as unknown as Json[],
      basedOn: p.basedOn,
      approvedAt: p.approvedAt ?? null,
      updatedAt: deps.clock.now(),
    };
    db.insert(dayPlans)
      .values({ date: p.date, ...values })
      .onConflictDoUpdate({ target: dayPlans.date, set: values })
      .run();
  };

  function freshProposal(date: string, lengths?: Record<string, number>): DayPlan {
    const queued = db
      .select({ id: queueItems.id, title: queueItems.title, notBefore: queueItems.notBefore })
      .from(queueItems)
      .where(eq(queueItems.status, 'queued'))
      .orderBy(asc(queueItems.position))
      .all()
      .filter((q) => q.notBefore === null);
    return proposePlan({
      date,
      zone: zone(),
      settings: settings(),
      events: eventsOn(date),
      items: items().filter((i) => !i.key.startsWith('queue:')),
      queued,
      freeSlots: deps.freeSlots(),
      now: deps.clock.now(),
      ...(lengths ? { lengths } : {}),
    });
  }

  /** The day's plan as it stands: proposed if none was approved, stale after a calendar change. */
  function plan(): (DayPlan & { difference?: string[] }) | null {
    const date = today();
    if (!workDaySet(settings().workDays).has(new Date(`${date}T12:00:00Z`).getUTCDay()))
      return readPlan(date);
    const stored = readPlan(date);
    if (!stored || stored.status === 'proposed') {
      const lengths = stored ? Object.fromEntries(stored.entries.map((e) => [e.ref, e.minutes])) : undefined;
      const proposal = freshProposal(date, lengths);
      if (
        !stored ||
        JSON.stringify(stored.entries) !== JSON.stringify(proposal.entries) ||
        stored.basedOn !== proposal.basedOn
      ) {
        writePlan(proposal);
        if (!stored && deps.enabled())
          events.append({ type: 'today.plan_proposed', data: { entries: proposal.entries.length } });
      }
      return proposal;
    }
    const status = planStatus(stored, date, eventsOn(date));
    if (status === 'stale' && stored.status !== 'stale') {
      const updated = { ...stored, status: 'stale' as const };
      writePlan(updated);
      events.append({ type: 'today.plan_stale', data: { entries: stored.entries.length } });
      return { ...updated, difference: planDifference(stored, freshProposal(date)) };
    }
    if (status === 'stale') return { ...stored, difference: planDifference(stored, freshProposal(date)) };
    // Entries for items that are gone are dropped. Approved starts keep their place.
    const live = new Set(items().map((i) => i.key));
    const queuedIds = new Set(
      db
        .select({ id: queueItems.id })
        .from(queueItems)
        .where(inArray(queueItems.status, ['queued', 'started']))
        .all()
        .map((q) => q.id),
    );
    const pruned = pruneEntries(stored, live, queuedIds);
    if (pruned !== stored) writePlan(pruned);
    return pruned;
  }

  /**
   * Approves the day's plan: sets `notBefore` on its start entries' queue items. Nothing starts
   * now: at each time the queue runs its usual checks.
   */
  function approve(input: z.input<typeof ApprovePlanInput> = {}): DayPlan {
    const { date = today() } = ApprovePlanInput.parse(input);
    if (date !== today()) throw new StruktError('INVALID_INPUT', 'Only today’s plan can be approved.');
    const current = plan();
    if (!current) throw new StruktError('NOT_FOUND', 'There is no plan for today.');
    // A stale plan is approved as it is now, from the new calendar.
    const p = current.status === 'stale' ? freshProposal(date) : current;
    const approvedAt = deps.clock.now();
    database.transaction(() => {
      // Starts from an earlier approval that this plan no longer has go back to waiting their turn.
      const old = readPlan(date);
      const keep = new Set(p.entries.filter((e) => e.kind === 'start').map((e) => e.ref));
      for (const e of old?.entries ?? []) {
        if (e.kind === 'start' && !keep.has(e.ref))
          db.update(queueItems)
            .set({ notBefore: null })
            .where(and(eq(queueItems.id, e.ref), eq(queueItems.status, 'queued')))
            .run();
      }
      for (const e of p.entries) {
        if (e.kind !== 'start') continue;
        db.update(queueItems)
          .set({ notBefore: e.at, updatedAt: approvedAt })
          .where(and(eq(queueItems.id, e.ref), eq(queueItems.status, 'queued')))
          .run();
      }
      writePlan({ ...p, status: 'approved', approvedAt });
      events.append({
        type: 'today.plan_approved',
        data: { entries: p.entries.length, starts: p.entries.filter((e) => e.kind === 'start').length },
      });
    });
    return { ...p, status: 'approved', approvedAt };
  }

  /** Moves an entry, changes its length, or takes it out. A start you move gets its new time. */
  function change(input: z.input<typeof ChangePlanInput>): DayPlan {
    const { entryId, at, minutes, remove } = ChangePlanInput.parse(input);
    const date = today();
    const stored = readPlan(date) ?? plan();
    if (!stored) throw new StruktError('NOT_FOUND', 'There is no plan for today.');
    const entry = stored.entries.find((e) => e.id === entryId);
    if (!entry) throw new StruktError('NOT_FOUND', 'That isn’t in today’s plan.');
    let next: DayPlan;
    if (remove) next = { ...stored, entries: stored.entries.filter((e) => e.id !== entryId) };
    else
      next = changeEntry(stored, entryId, {
        ...(at !== undefined ? { at } : {}),
        ...(minutes !== undefined ? { minutes } : {}),
      });
    database.transaction(() => {
      if (stored.status === 'approved' && entry.kind === 'start') {
        const moved = next.entries.find((e) => e.id === entryId);
        db.update(queueItems)
          .set({ notBefore: moved ? moved.at : null })
          .where(and(eq(queueItems.id, entry.ref), eq(queueItems.status, 'queued')))
          .run();
      }
      writePlan(next);
    });
    return next;
  }

  /**
   * Starts that came due and still wait, with why. Each is recorded once as `today.start_held`.
   */
  function held(p: DayPlan | null): { entryId: string; reason: string }[] {
    if (!p || p.status !== 'approved') return [];
    const now = deps.clock.now();
    const due = p.entries.filter((e) => e.kind === 'start' && e.at <= now);
    if (!due.length) return [];
    const waiting = new Set(
      db
        .select({ id: queueItems.id })
        .from(queueItems)
        .where(
          and(
            eq(queueItems.status, 'queued'),
            inArray(
              queueItems.id,
              due.map((e) => e.ref),
            ),
          ),
        )
        .all()
        .map((r) => r.id),
    );
    const reason = deps.heldBy?.() ?? null;
    const out: { entryId: string; reason: string }[] = [];
    for (const e of due) {
      if (!waiting.has(e.ref)) continue;
      const words = !reason
        ? 'Starting'
        : /memory/i.test(reason)
          ? 'Waiting for memory'
          : /slot/i.test(reason)
            ? 'Waiting for a slot'
            : /paused/i.test(reason)
              ? 'The queue is paused'
              : reason;
      out.push({ entryId: e.id, reason: words });
      if (reason && !heldRecorded.has(e.id)) {
        heldRecorded.add(e.id);
        events.append({
          type: 'today.start_held',
          subjectType: 'queue_item',
          subjectId: e.ref,
          data: { reason: words },
        });
      }
    }
    return out;
  }

  // Item state -------------------------------------------------------------------------------

  function setState(key: string, values: { snoozedUntil?: number | null; dismissedAt?: number | null }) {
    const set = { ...values, updatedAt: deps.clock.now() };
    db.insert(todayItemState)
      .values({ key, ...set })
      .onConflictDoUpdate({ target: todayItemState.key, set })
      .run();
    briefCache = null;
  }

  // Meetings ---------------------------------------------------------------------------------

  /** An occurrence by its uid, or by the short ref a notification's route carries. */
  function meeting(uidOrRef: string): CalendarEvent {
    const e =
      deps.calendar.event(uidOrRef) ??
      (/^[0-9a-f]{16}$/.test(uidOrRef)
        ? eventsOn(today())
            .concat(eventsOn(nextDate(today())))
            .find((x) => meetingRef(x.uid) === uidOrRef)
        : undefined);
    if (!e) throw new StruktError('NOT_FOUND', 'That meeting isn’t in your calendar now.');
    return e;
  }

  function notesRow(uid: string) {
    return db.select().from(meetingNotes).where(eq(meetingNotes.eventUid, uid)).get();
  }

  async function prep(uidOrRef: string) {
    const e = meeting(uidOrRef);
    const uid = e.uid;
    const links = linksFor(e);
    const all = items();
    const byKey = new Map(all.map((i) => [i.key, i]));
    // What changed since this meeting last met: events on its linked spaces since then.
    const previous = e.seriesUid
      ? deps.calendar
          .events({ from: e.start - 35 * 86_400_000, to: e.start - 1 })
          .filter((x) => x.seriesUid === e.seriesUid)
          .at(-1)
      : undefined;
    const since = previous?.end ?? e.start - 7 * 86_400_000;
    const changes: { ref: string; text: string }[] = [];
    for (const l of links) {
      const item = byKey.get(l.ref);
      const spaceId = item?.spaceId ?? (l.ref.startsWith('space:') ? l.ref.slice(6) : undefined);
      if (!spaceId) continue;
      const rows = events
        .list({ subjectType: 'space', subjectId: spaceId, newest: true, limit: 50 })
        .filter((r) => r.at >= since && (r.type === 'space.status_changed' || r.type.startsWith('pr.')));
      if (rows.length)
        changes.push({
          ref: l.ref,
          text: `${rows.length} ${rows.length === 1 ? 'change' : 'changes'} since the last time`,
        });
    }
    const notes = notesRow(uid);
    return {
      event: e,
      links: links.map((l) => {
        const item = byKey.get(l.ref);
        return {
          ...l,
          ...(item ? { needs: item.needs, blocking: item.blocking, title: item.title } : {}),
          ...(changes.find((c) => c.ref === l.ref)
            ? { changed: changes.find((c) => c.ref === l.ref)!.text }
            : {}),
        };
      }),
      notes: notes?.text ?? '',
      drafts: (notes?.drafts ?? []) as unknown as TicketDraft[],
    };
  }

  function link(input: z.input<typeof MeetingLinkInput>) {
    const { uid, ref, remove } = MeetingLinkInput.parse(input);
    const e = meeting(uid);
    const key = meetingKey(e);
    if (remove)
      db.delete(meetingLinks)
        .where(and(eq(meetingLinks.meetingKey, key), eq(meetingLinks.ref, ref)))
        .run();
    else db.insert(meetingLinks).values({ meetingKey: key, ref, addedBy: 'you' }).onConflictDoNothing().run();
    briefCache = null;
    return linksFor(e);
  }

  async function saveNotes(input: z.input<typeof SaveNotesInput>): Promise<TicketDraft[]> {
    const { uid, text } = SaveNotesInput.parse(input);
    const e = meeting(uid);
    const prev = (notesRow(uid)?.drafts ?? []) as unknown as TicketDraft[];
    let found = draftsFromNotes(text, e.title);
    if (settings().ai && deps.smallModel && text.trim()) {
      try {
        const answer = await deps.smallModel(actionItemsPrompt(text, e.title));
        const fromAi = draftsFromAnswer(answer, text, e.title);
        if (fromAi.length) found = fromAi;
      } catch {
        // The plain drafts stand.
      }
    }
    const drafts = mergeDrafts(prev, found);
    const values = { text, drafts: drafts as unknown as Json[], updatedAt: deps.clock.now() };
    db.insert(meetingNotes)
      .values({ eventUid: uid, ...values })
      .onConflictDoUpdate({ target: meetingNotes.eventUid, set: values })
      .run();
    events.append({ type: 'meeting.notes_saved', subjectType: 'meeting', data: { drafts: drafts.length } });
    return drafts;
  }

  /** Creates one draft's ticket, after your Confirm. Offline it waits in the Outbox. */
  async function createFromDraft(input: z.input<typeof DraftInput>): Promise<TicketDraft> {
    const { uid, draftId, title, projectId } = DraftInput.parse(input);
    const row = notesRow(uid);
    const drafts = (row?.drafts ?? []) as unknown as TicketDraft[];
    const d = drafts.find((x) => x.id === draftId);
    if (!d) throw new StruktError('NOT_FOUND', 'That draft isn’t there. Save the notes again.');
    if (d.state === 'created') return d;
    const final = { title: title ?? d.title, body: d.body, ...(projectId ? { projectId } : {}) };
    let next: TicketDraft;
    if (!deps.online() || !deps.createTicket) {
      if (!deps.hold) throw new StruktError('UNAVAILABLE', 'No tracker is connected to create tickets in.');
      deps.hold({
        kind: 'create_ticket',
        key: `create_ticket:${uid}:${draftId}`,
        title: `Create ${final.title}`,
        payload: { ...final, uid, draftId },
      });
      next = { ...d, title: final.title, state: 'waiting' };
    } else {
      const created = await deps.createTicket(final);
      next = { ...d, title: final.title, state: 'created', created };
    }
    const updated = drafts.map((x) => (x.id === draftId ? next : x));
    db.update(meetingNotes)
      .set({ drafts: updated as unknown as Json[], updatedAt: deps.clock.now() })
      .where(eq(meetingNotes.eventUid, uid))
      .run();
    return next;
  }

  /** Marks a draft created once the Outbox sent it. */
  function draftSent(uid: string, draftId: string, created: { key: string; url?: string }) {
    const row = notesRow(uid);
    if (!row) return;
    const drafts = (row.drafts as unknown as TicketDraft[]).map((x) =>
      x.id === draftId ? { ...x, state: 'created' as const, created } : x,
    );
    db.update(meetingNotes)
      .set({ drafts: drafts as unknown as Json[] })
      .where(eq(meetingNotes.eventUid, uid))
      .run();
  }

  // Standup ----------------------------------------------------------------------------------

  function standupSince(date: string): number {
    const s = settings();
    const last = db.select().from(standups).where(lt(standups.date, date)).orderBy(desc(standups.date)).get();
    const prev = previousWorkDay(date, workDaySet(s.workDays)) ?? nextDate(date, -1);
    const from = last && last.date >= prev ? last.date : prev;
    return atLocal(from, s.workStart, zone());
  }

  async function standup(input: z.input<typeof StandupInput> = {}) {
    const { format = 'plain' } = StandupInput.parse(input);
    const date = today();
    const since = standupSince(date);
    const rows = events
      .list({
        types: ['space.status_changed', 'pr.opened', 'pr.merged', 'review.finished', 'work.status_moved'],
        limit: 5000,
      })
      .filter((e) => e.at >= since);
    const spaceRows = db.select().from(spaces).all();
    const byId = new Map(spaceRows.map((s) => [s.id, s]));
    const workRows = new Map(
      db
        .select()
        .from(workItems)
        .all()
        .map((w) => [w.id, w]),
    );
    const prBySpace = new Map(
      db
        .select()
        .from(pullRequests)
        .all()
        .map((p) => [p.spaceId, p.number]),
    );
    const waiting = new Map<string, string>();
    for (const c of db.select().from(inboxItems).where(eq(inboxItems.state, 'open')).all())
      if (c.spaceId && c.payload.blocking === true && !waiting.has(c.spaceId))
        waiting.set(c.spaceId, c.title);
    const nextRow = db.select().from(standups).where(eq(standups.date, date)).get();
    const p = readPlan(date);
    const firstAttend = p?.entries.find((e) => e.kind === 'attend' && e.reason === 'free_block');
    const nextLine: StandupLine | undefined = nextRow?.nextRef
      ? { title: items().find((i) => i.key === nextRow.nextRef)?.title ?? nextRow.nextRef }
      : firstAttend
        ? { title: firstAttend.title }
        : undefined;
    const facts = standupFacts(
      rows,
      {
        space: (id) => {
          const s = byId.get(id);
          return s ? { title: s.title, ticket: s.ticket?.key ?? null, status: s.status } : undefined;
        },
        workItem: (id) => {
          const w = workRows.get(id);
          return w ? { key: w.key, title: w.title } : undefined;
        },
        open: spaceRows
          .filter((s) => s.kind !== 'config' && !['done', 'archived', 'new'].includes(s.status))
          .map((s) => ({
            id: s.id,
            title: s.title,
            ticket: s.ticket?.key ?? null,
            status: s.status,
            prNumber: prBySpace.get(s.id) ?? null,
          })),
        // A card named after its own space (as a host may name them) says only that it waits, not the name again.
        waitingOn: (id) => {
          const t = waiting.get(id);
          if (t === undefined) return undefined;
          return t.trim() && t.trim() !== byId.get(id)?.title.trim() ? `waits on you: ${t}` : 'waits on you';
        },
      },
      nextLine,
    );
    const plain = formatStandup(facts, format as StandupFormat);
    let text = plain;
    let polished = false;
    if (settings().ai && deps.smallModel) {
      try {
        const answer = (await deps.smallModel(polishPrompt(plain))).trim();
        if (acceptPolish(plain, answer)) {
          text = answer;
          polished = true;
        }
      } catch {
        // The plain draft stands.
      }
    }
    const values = { text, updatedAt: deps.clock.now() };
    db.insert(standups)
      .values({ date, ...values })
      .onConflictDoUpdate({ target: standups.date, set: values })
      .run();
    events.append({
      type: 'standup.drafted',
      data: { done: facts.done.length, blocked: facts.blocked.length, polished },
    });
    return { date, since, format, text, polished, facts };
  }

  /** Picks tomorrow's first item (End the day, the Standup tab). It shows in the next brief. */
  function pickNext(input: z.input<typeof PickNextInput>) {
    const { ref } = PickNextInput.parse(input);
    const date = today();
    const values = { nextRef: ref, updatedAt: deps.clock.now() };
    db.insert(standups)
      .values({ date, text: '', ...values })
      .onConflictDoUpdate({ target: standups.date, set: values })
      .run();
    return { date, ref };
  }

  // Housekeeping ------------------------------------------------------------------------------

  /** Removes old state: item state after 14 days, plans and standups after 30, notes per setting. */
  function prune() {
    const now = deps.clock.now();
    const date = today();
    db.delete(todayItemState)
      .where(lt(todayItemState.updatedAt, now - ITEM_STATE_KEEP_MS))
      .run();
    db.delete(dayPlans)
      .where(lt(dayPlans.date, nextDate(date, -PLANS_KEEP_DAYS)))
      .run();
    db.delete(standups)
      .where(lt(standups.date, nextDate(date, -STANDUPS_KEEP_DAYS)))
      .run();
    db.delete(meetingNotes)
      .where(lt(meetingNotes.updatedAt, now - settings().notesKeepDays * 86_400_000))
      .run();
    // Yesterday's approved plan expires at midnight.
    for (const r of db
      .select()
      .from(dayPlans)
      .where(and(lt(dayPlans.date, date), inArray(dayPlans.status, ['proposed', 'approved', 'stale'])))
      .all())
      db.update(dayPlans).set({ status: 'expired' }).where(eq(dayPlans.date, r.date)).run();
    // Scheduled starts left from a day that ended wait their turn again.
    const dayStart = dayRange(date, zone()).from;
    db.update(queueItems)
      .set({ notBefore: null })
      .where(and(eq(queueItems.status, 'queued'), lt(queueItems.notBefore, dayStart)))
      .run();
  }

  const api = {
    settings,
    items,
    brief,
    briefText: () => briefText(brief()),
    plan,
    approve,
    change,
    propose: () => freshProposal(today()),
    meeting: prep,
    link,
    saveNotes,
    createFromDraft,
    draftSent,
    standup,
    pickNext,
    prune,
    events: (date = today()) => eventsOn(date),

    snooze(input: z.input<typeof SnoozeInput>) {
      const { key, until, minutes } = SnoozeInput.parse(input);
      const at = until ?? deps.clock.now() + (minutes ?? 60) * 60_000;
      setState(key, { snoozedUntil: at });
      return { key, until: at };
    },

    dismiss(input: z.input<typeof DismissInput>) {
      const { key } = DismissInput.parse(input);
      setState(key, { dismissedAt: deps.clock.now() });
      return { key };
    },

    /** Everything Today's screens show, in one answer. */
    view(): TodayView {
      const date = today();
      const b = brief();
      const p = plan();
      const now = deps.clock.now();
      const ev = eventsOn(date);
      const n = nextMeeting(ev, now);
      const h = held(p);
      const all = deps.settings();
      const sources = deps.calendar.list().filter((c) => c.enabled);
      const synced = sources.reduce<number | undefined>(
        (m, c) => (c.lastSyncAt && (!m || c.lastSyncAt > m) ? c.lastSyncAt : m),
        undefined,
      );
      const failing = sources.find((c) => c.lastError)?.lastError ?? undefined;
      return {
        enabled: deps.enabled(),
        date,
        brief: b,
        plan: p ? { ...p, ...(h.length ? { held: h } : {}) } : null,
        blocks: freeBlocks(date, zone(), ev, settings(), now),
        ...(n
          ? {
              next: {
                uid: n.uid,
                title: n.title,
                start: n.start,
                end: n.end,
                ...(n.joinUrl ? { joinUrl: n.joinUrl } : {}),
                links: linksFor(n),
              },
            }
          : {}),
        calendars: sources.length,
        now,
        calendar: {
          ...(sources[0] ? { name: calendarName(sources[0].kind, sources[0].host, sources[0].name) } : {}),
          ...(synced ? { syncedAt: synced } : {}),
          ...(failing ? { error: failing } : {}),
        },
        evening: !b.dayOff && now >= atLocal(date, settings().endDayAt, zone()),
        setup: setupCards({
          calendars: sources.length,
          calendarError: failing,
          mentions: all['features.people'] === true ? 'on' : 'off',
          hidden: Array.isArray(all['today.hiddenCards']) ? (all['today.hiddenCards'] as string[]) : [],
        }),
      };
    },

    /** Free minutes left today, for the menu bar and focus. */
    freeMinutesLeft(): number {
      const date = today();
      return freeMinutes(freeBlocks(date, zone(), eventsOn(date), settings(), deps.clock.now()));
    },

    /** Records held starts (the scheduler calls this when a start comes due). */
    checkHeld: () => held(readPlan(today())),
  };
  return api;
}
export type TodayService = ReturnType<typeof createToday>;
