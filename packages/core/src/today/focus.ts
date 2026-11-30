/**
 * Focus blocks (D36.17). While one runs, Strukt's notifications are held and arrive as one
 * digest at the end. Approvals an agent waits on still come through unless you turn that off.
 * An optional Shortcut runs at start and end, for macOS Focus: it must be one `shortcuts list`
 * names, and it runs with execFile arguments, never through a shell.
 */
import { and, desc, eq, focusSessions, isNull, type Database, type Json } from '@strukt/db';
import { newId, StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { TodayClock } from './time';

export const StartFocusInput = z.object({ minutes: z.number().int().min(5).max(240).default(50) }).strict();

export interface HeldNotice {
  title: string;
  body?: string;
  route?: string;
  blocking?: boolean;
}

export interface FocusDeps {
  database: Database;
  clock: TodayClock;
  letBlockingThrough: () => boolean;
  shortcutName: () => string;
  /** Lists and runs Shortcuts (`/usr/bin/shortcuts` through execFile in the app). */
  shortcuts?: { list(): Promise<string[]>; run(name: string): Promise<void> };
  /** Delivers one notification (the digest at the end). */
  deliver: (n: HeldNotice) => void;
}

/** A Shortcut name a person could have typed: no control characters, quotes or shell syntax. */
export function plainShortcutName(name: string): boolean {
  if (!name || name.length > 120) return false;
  for (const ch of name) {
    const c = ch.charCodeAt(0);
    if (c < 32 || c === 127) return false;
    if ('"\'`;$&|<>\\'.includes(ch)) return false;
  }
  return true;
}

export function createFocus(deps: FocusDeps) {
  const { db, events } = deps.database;
  let endTimer: ReturnType<typeof setTimeout> | null = null;

  const current = () =>
    db
      .select()
      .from(focusSessions)
      .where(isNull(focusSessions.endedAt))
      .orderBy(desc(focusSessions.startedAt))
      .get() ?? null;

  async function runShortcut(): Promise<void> {
    const name = deps.shortcutName().trim();
    if (!name || !deps.shortcuts) return;
    if (!plainShortcutName(name))
      throw new StruktError('INVALID_INPUT', 'That Shortcut name has characters Strukt won’t run.');
    const names = await deps.shortcuts.list();
    if (!names.includes(name)) throw new StruktError('NOT_FOUND', `There is no Shortcut called ${name}.`);
    await deps.shortcuts.run(name);
  }

  function arm(endsAt: number) {
    if (endTimer) clearTimeout(endTimer);
    endTimer = setTimeout(
      () => void api.stop().catch(() => undefined),
      Math.max(0, endsAt - deps.clock.now()),
    );
    endTimer.unref?.();
  }

  const api = {
    current() {
      const c = current();
      if (c && c.endsAt <= deps.clock.now()) {
        void api.stop();
        return null;
      }
      return c ? { id: c.id, startedAt: c.startedAt, endsAt: c.endsAt, held: c.held.length } : null;
    },

    async start(input: z.input<typeof StartFocusInput> = {}) {
      const { minutes } = StartFocusInput.parse(input);
      const existing = current();
      const now = deps.clock.now();
      if (existing && existing.endsAt > now) {
        db.update(focusSessions)
          .set({ endsAt: now + minutes * 60_000 })
          .where(eq(focusSessions.id, existing.id))
          .run();
        arm(now + minutes * 60_000);
        return api.current()!;
      }
      const id = newId('fcs');
      db.insert(focusSessions)
        .values({ id, startedAt: now, endsAt: now + minutes * 60_000 })
        .run();
      events.append({ type: 'focus.started', subjectType: 'focus', subjectId: id, data: { minutes } });
      arm(now + minutes * 60_000);
      await runShortcut().catch(() => undefined);
      return api.current()!;
    },

    /** Ends focus (early or on time) and delivers what was held as one digest. */
    async stop() {
      const c = current();
      if (!c) return { held: 0 };
      const now = deps.clock.now();
      db.update(focusSessions)
        .set({ endedAt: now })
        .where(and(eq(focusSessions.id, c.id), isNull(focusSessions.endedAt)))
        .run();
      if (endTimer) clearTimeout(endTimer);
      endTimer = null;
      const held = c.held as unknown as HeldNotice[];
      if (held.length) {
        const titles = [...new Set(held.map((h) => h.title))].slice(0, 3);
        deps.deliver({
          title:
            held.length === 1
              ? '1 notification while you focused'
              : `${held.length} notifications while you focused`,
          body: titles.join(', '),
          route: 'home',
        });
      }
      events.append({
        type: 'focus.ended',
        subjectType: 'focus',
        subjectId: c.id,
        data: { held: held.length, minutes: Math.round((now - c.startedAt) / 60_000) },
      });
      await runShortcut().catch(() => undefined);
      return { held: held.length };
    },

    /**
     * Whether a notification is held instead of shown now. Held ones wait for the digest.
     * An approval an agent waits on passes unless you turned that off.
     */
    hold(n: HeldNotice): boolean {
      const c = current();
      if (!c || c.endsAt <= deps.clock.now()) return false;
      if (n.blocking && deps.letBlockingThrough()) return false;
      const held = [
        ...(c.held as unknown as HeldNotice[]),
        {
          title: n.title.slice(0, 200),
          ...(n.body ? { body: n.body.slice(0, 500) } : {}),
          ...(n.route ? { route: n.route } : {}),
        },
      ];
      db.update(focusSessions)
        .set({ held: held.slice(-200) as unknown as Json[] })
        .where(eq(focusSessions.id, c.id))
        .run();
      return true;
    },

    /** Minutes focused per local day, for Activity. */
    minutesByDay(days = 7): { day: number; minutes: number }[] {
      const since = deps.clock.now() - days * 86_400_000;
      const rows = db
        .select()
        .from(focusSessions)
        .all()
        .filter((r) => r.startedAt >= since);
      const out = new Map<number, number>();
      for (const r of rows) {
        const end = r.endedAt ?? Math.min(r.endsAt, deps.clock.now());
        const day = Math.floor(r.startedAt / 86_400_000) * 86_400_000;
        out.set(day, (out.get(day) ?? 0) + Math.max(0, Math.round((end - r.startedAt) / 60_000)));
      }
      return [...out.entries()].sort((a, b) => a[0] - b[0]).map(([day, minutes]) => ({ day, minutes }));
    },

    dispose() {
      if (endTimer) clearTimeout(endTimer);
      endTimer = null;
    },
  };
  // A focus that was running when Strukt stopped ends on time.
  const running = current();
  if (running) arm(running.endsAt);
  return api;
}
export type FocusService = ReturnType<typeof createFocus>;
