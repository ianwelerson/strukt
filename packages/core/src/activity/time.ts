import { and, calls, eq, events, gte, lt, presence, spaces, sql, type Database } from '@strukt/db';
import { z } from 'zod';
import type { SettingsService } from '../settings';

export const MINUTE = 60_000;
/** You count as at the Mac while the system saw input in the last three minutes. */
export const IDLE_AFTER_MS = 3 * MINUTE;

export const PresenceBeatInput = z.object({
  /** How long since the Mac last saw keyboard or mouse input. */
  idleMs: z
    .number()
    .int()
    .min(0)
    .max(30 * 24 * 60 * MINUTE)
    .default(0),
  /** Strukt's window has focus. */
  focused: z.boolean().default(true),
  /** The space on screen, when Strukt shows one. */
  spaceId: z.string().min(1).max(64).nullish(),
});

export const TimeDayInput = z.object({
  /** Any time on the day, ms since the epoch; today by default. */
  day: z.number().int().min(0).optional(),
});
export const TimeRangeInput = z
  .object({ days: z.union([z.literal(7), z.literal(30)]).default(7) })
  .default({ days: 7 });

export interface TimeItem {
  /** The space, or null for time at the Mac no space can claim. */
  spaceId: string | null;
  projectId: string | null;
  title: string;
  ticket: string | null;
  /** Your time, in whole minutes. Items sum to the working day. */
  minutes: number;
  /** How long the AI worked in this space that day. */
  agentMinutes: number;
  turns: number;
  /** One line for a time sheet. */
  description: string;
}

export interface TimeDay {
  day: number;
  mode: 'counted' | 'fixed';
  /** Your working day in minutes: counted from presence, or the fixed hours. */
  workingMinutes: number;
  /** First and last minute at the Mac. */
  start: number | null;
  end: number | null;
  items: TimeItem[];
  /** Ready to paste into a time sheet. */
  text: string;
}

export interface TimeRange {
  days: number;
  since: number;
  workingMinutes: number;
  agentMinutes: number;
  byProject: { projectId: string | null; minutes: number; agentMinutes: number }[];
  /** focusMinutes: focus blocks that ended that day (Today's Focus). */
  byDay: { day: number; minutes: number; agentMinutes: number; focusMinutes: number }[];
  focusMinutes: number;
}

const midnightOf = (t: number) => new Date(t).setHours(0, 0, 0, 0);
const nextMidnight = (t: number) => {
  const d = new Date(midnightOf(t));
  d.setDate(d.getDate() + 1);
  return d.getTime();
};

/** "2h 15m", "45m". */
export function hoursText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
}

/**
 * Splits whole minutes over shares so they add up exactly (largest remainder first).
 */
export function apportion(total: number, shares: number[]): number[] {
  const sum = shares.reduce((a, b) => a + b, 0);
  if (sum <= 0 || total <= 0) return shares.map(() => 0);
  const exact = shares.map((s) => (s * total) / sum);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    out[i]!++;
    left--;
  }
  return out;
}

/** Your time and the agents' time: presence beats in, time sheets out. */
export function createTime(database: Database, deps: { settings: SettingsService }) {
  const { db } = database;

  function turnsBetween(from: number, to: number) {
    return db
      .select({ spaceId: calls.spaceId, startedAt: calls.startedAt, endedAt: calls.endedAt })
      .from(calls)
      .where(
        and(
          eq(calls.kind, 'turn'),
          lt(calls.startedAt, to),
          gte(sql`coalesce(${calls.endedAt}, ${Date.now()})`, from),
        ),
      )
      .all()
      .filter((t): t is { spaceId: string; startedAt: number; endedAt: number | null } => Boolean(t.spaceId));
  }

  function day(input: z.input<typeof TimeDayInput> = {}, now = Date.now()): TimeDay {
    const from = midnightOf(TimeDayInput.parse(input).day ?? now);
    const to = nextMidnight(from);
    const s = deps.settings.get();
    const mode = s['time.workingDay'];
    const breakMs = s['time.breakMinutes'] * MINUTE;
    const rows = db
      .select()
      .from(presence)
      .where(and(gte(presence.minute, from), lt(presence.minute, to)))
      .orderBy(presence.minute)
      .all();
    const turns = turnsBetween(from, to);

    // Each working minute: where you were, then what the agents ran. Short breaks count and
    // go to whatever you were on before them.
    const minutes: { at: number; spaceId: string | null; gap?: boolean }[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      minutes.push({ at: r.minute, spaceId: r.focused ? r.spaceId : null });
      const next = rows[i + 1];
      if (next && next.minute - r.minute > MINUTE && next.minute - r.minute - MINUTE <= breakMs)
        for (let m = r.minute + MINUTE; m < next.minute; m += MINUTE)
          minutes.push({ at: m, spaceId: null, gap: true });
    }
    const share = new Map<string | null, number>();
    let previous: Map<string | null, number> | null = null;
    for (const m of minutes) {
      let parts: Map<string | null, number>;
      if (m.spaceId) parts = new Map([[m.spaceId, 1]]);
      else {
        const running = [
          ...new Set(
            turns
              .filter((t) => t.startedAt < m.at + MINUTE && (t.endedAt ?? now) > m.at)
              .map((t) => t.spaceId),
          ),
        ];
        // Each moment is shared across the spaces working in it.
        parts = running.length
          ? new Map(running.map((id) => [id, 1 / running.length]))
          : m.gap && previous
            ? previous
            : new Map([[null, 1]]);
      }
      for (const [k, v] of parts) share.set(k, (share.get(k) ?? 0) + v);
      previous = parts;
    }
    const counted = minutes.length;
    const workingMinutes = mode === 'fixed' ? (counted ? Math.round(s['time.hours'] * 60) : 0) : counted;
    const keys = [...share.keys()];
    const fitted = apportion(
      workingMinutes,
      keys.map((k) => share.get(k)!),
    );

    const agent = new Map<string, { ms: number; turns: number }>();
    for (const t of turns) {
      const a = agent.get(t.spaceId) ?? { ms: 0, turns: 0 };
      a.ms += Math.max(0, Math.min(t.endedAt ?? now, to) - Math.max(t.startedAt, from));
      a.turns++;
      agent.set(t.spaceId, a);
    }
    const ids = [...new Set([...keys.filter((k): k is string => k !== null), ...agent.keys()])];
    const info = new Map(
      ids.length
        ? db
            .select({
              id: spaces.id,
              title: spaces.title,
              ticket: spaces.ticket,
              projectId: spaces.projectId,
            })
            .from(spaces)
            .all()
            .filter((r) => ids.includes(r.id))
            .map((r) => [r.id, r])
        : [],
    );
    const items: TimeItem[] = [];
    const add = (key: string | null, minutesOf: number) => {
      const sp = key ? info.get(key) : undefined;
      const a = key ? agent.get(key) : undefined;
      const agentMinutes = Math.round((a?.ms ?? 0) / MINUTE);
      const title = key ? (sp?.title ?? 'Removed space') : 'Other work at the Mac';
      const ticket = sp?.ticket ? (sp.ticket.key ?? sp.ticket.id) : null;
      const turnsText = a?.turns
        ? `, ${a.turns} AI turn${a.turns === 1 ? '' : 's'} (${hoursText(agentMinutes)})`
        : '';
      items.push({
        spaceId: key,
        projectId: sp?.projectId ?? null,
        title,
        ticket,
        minutes: minutesOf,
        agentMinutes,
        turns: a?.turns ?? 0,
        description: `${ticket ? `${ticket} ` : ''}${title}${turnsText}`,
      });
    };
    keys.forEach((k, i) => add(k, fitted[i]!));
    for (const id of agent.keys()) if (!share.has(id)) add(id, 0);
    items.sort((x, y) => y.minutes - x.minutes || y.agentMinutes - x.agentMinutes);

    const date = new Date(from).toLocaleDateString('en-CA');
    const text = [
      `${date}  ${hoursText(workingMinutes)}`,
      ...items.filter((i) => i.minutes > 0).map((i) => `${hoursText(i.minutes).padEnd(7)} ${i.description}`),
    ].join('\n');
    return {
      day: from,
      mode,
      workingMinutes,
      start: rows[0]?.minute ?? null,
      end: rows.length ? rows.at(-1)!.minute + MINUTE : null,
      items,
      text,
    };
  }

  return {
    /** A presence beat from the app. Only minutes you were at the Mac are kept. */
    beat(input: z.input<typeof PresenceBeatInput>, now = Date.now()): { present: boolean } {
      const beat = PresenceBeatInput.parse(input);
      const present = beat.idleMs < IDLE_AFTER_MS;
      if (!present) return { present };
      const minute = Math.floor(now / MINUTE) * MINUTE;
      const spaceId = beat.focused ? (beat.spaceId ?? null) : null;
      db.insert(presence)
        .values({ minute, spaceId, focused: beat.focused })
        .onConflictDoUpdate({
          target: presence.minute,
          set: beat.focused ? { spaceId, focused: true } : { focused: sql`${presence.focused}` },
        })
        .run();
      return { present };
    },

    day,

    /** Your time and agent time by project and by day, over the last 7 or 30 days. */
    range(input: z.input<typeof TimeRangeInput> = {}, now = Date.now()): TimeRange {
      const { days } = TimeRangeInput.parse(input);
      const project = new Map<string | null, { minutes: number; agentMinutes: number }>();
      const byDay: TimeRange['byDay'] = [];
      let start = midnightOf(now);
      for (let i = 0; i < days - 1; i++) start = midnightOf(start - 1);
      // Focus blocks, from the minutes each one recorded when it ended.
      const focus = db
        .select({ at: events.at, data: events.data })
        .from(events)
        .where(and(eq(events.type, 'focus.ended'), gte(events.at, start)))
        .all();
      for (let d = start; d <= now; d = nextMidnight(d)) {
        const t = day({ day: d }, now);
        const end = nextMidnight(d);
        const focusMinutes = focus
          .filter((f) => f.at >= d && f.at < end)
          .reduce((n, f) => n + (typeof f.data.minutes === 'number' ? Math.max(0, f.data.minutes) : 0), 0);
        let agentMinutes = 0;
        for (const item of t.items) {
          const p = project.get(item.projectId) ?? { minutes: 0, agentMinutes: 0 };
          p.minutes += item.minutes;
          p.agentMinutes += item.agentMinutes;
          agentMinutes += item.agentMinutes;
          project.set(item.projectId, p);
        }
        byDay.push({ day: d, minutes: t.workingMinutes, agentMinutes, focusMinutes });
      }
      return {
        days,
        since: start,
        workingMinutes: byDay.reduce((n, d) => n + d.minutes, 0),
        agentMinutes: byDay.reduce((n, d) => n + d.agentMinutes, 0),
        focusMinutes: byDay.reduce((n, d) => n + d.focusMinutes, 0),
        byProject: [...project]
          .map(([projectId, v]) => ({ projectId, ...v }))
          .sort((a, b) => b.minutes - a.minutes || b.agentMinutes - a.agentMinutes),
        byDay,
      };
    },

    /** Presence older than a year is dropped. */
    prune(now = Date.now()): number {
      return db
        .delete(presence)
        .where(lt(presence.minute, now - 366 * 24 * 60 * MINUTE))
        .run().changes;
    },
  };
}
export type TimeService = ReturnType<typeof createTime>;
