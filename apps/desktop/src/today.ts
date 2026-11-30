/**
 * Today in the app's main process (ADR 0078):
 *
 * - **The calendars on this Mac.** The main process holds the Calendar permission (it has
 *   Strukt's bundle identity, so the prompt names Strukt). It reads a week of events with
 *   EventKit and hands them to the engine every few minutes while a Mac calendar is connected.
 *   It asks for access only when you turn that on, never at launch.
 * - **Meeting alerts** get Join and Prep. Join opens only an https link to a meeting service or
 *   a meeting app's own scheme on a short list, and only from your click.
 * - **The menu bar** shows what is next ("Standup in 12 min"), updated on minute boundaries by one
 *   timer.
 */
import { safeJoinUrl } from '@strukt/provider-calendar/joinLink';
import type { MacCalendars, MacEvent } from '@strukt/native-darwin/calendar';

/** How often the Mac's calendars are read while one is connected. */
export const MAC_CALENDAR_EVERY_MS = 5 * 60_000;

/** Meeting apps' own schemes Join may open, besides https links to meeting services. */
export const MEETING_SCHEMES = ['zoommtg:', 'zoomus:', 'msteams:', 'webex:', 'facetime:'] as const;

/** A link Join may open, or undefined. https only to meeting hosts, or a meeting app's scheme. */
export function joinable(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  const https = safeJoinUrl(s);
  if (https) return https;
  try {
    const u = new URL(s);
    if ((MEETING_SCHEMES as readonly string[]).includes(u.protocol) && !u.username && !u.password)
      return u.href;
  } catch {
    // Not a link.
  }
  return undefined;
}

export interface CalendarBridgeDeps {
  addon: MacCalendars | null;
  /** The engine's calendars (no addresses). */
  sources: () => Promise<{ kind: string; calendars: string[]; enabled: boolean }[] | null>;
  /** Hands events to the engine (`calendar.pushMacEvents`). */
  push: (input: {
    events: MacEvent[];
    denied?: 'denied' | 'restricted' | 'not_determined' | null;
  }) => Promise<unknown>;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (t: unknown) => void;
}

export function createMacCalendarBridge(deps: CalendarBridgeDeps) {
  const now = deps.now ?? Date.now;
  let timer: unknown = null;
  let running = false;

  async function sync(): Promise<{ pushed: number; state: string }> {
    if (running) return { pushed: 0, state: 'busy' };
    running = true;
    try {
      const cal = deps.addon;
      if (!cal) return { pushed: 0, state: 'unavailable' };
      const sources = await deps.sources().catch(() => null);
      const mac = sources?.find((s) => s.kind === 'eventkit' && s.enabled);
      if (!mac) return { pushed: 0, state: 'not_connected' };
      const auth = cal.authorization();
      if (auth === 'denied' || auth === 'restricted' || auth === 'not_determined' || auth === 'write_only') {
        await deps.push({ events: [], denied: auth === 'write_only' ? 'denied' : auth });
        return { pushed: 0, state: auth };
      }
      const t = now();
      const events = cal.events(
        t - 86_400_000,
        t + 8 * 86_400_000,
        mac.calendars.length ? mac.calendars : undefined,
      );
      await deps.push({ events: events.slice(0, 2000), denied: null });
      return { pushed: events.length, state: 'authorized' };
    } finally {
      running = false;
    }
  }

  return {
    sync,
    /** Asks macOS once (your click on Use calendars on this Mac), then reads. */
    async requestAccess(): Promise<boolean> {
      const cal = deps.addon;
      if (!cal) return false;
      const ok = cal.authorization() === 'authorized' || (await cal.requestAccess());
      await sync().catch(() => undefined);
      return ok;
    },
    calendars: () => deps.addon?.calendars() ?? [],
    authorization: () => deps.addon?.authorization() ?? 'restricted',
    start() {
      if (timer !== null) return;
      const every =
        deps.setInterval ??
        ((fn: () => void, ms: number) => {
          const t = setInterval(fn, ms);
          t.unref?.();
          return t;
        });
      timer = every(() => void sync().catch(() => undefined), MAC_CALENDAR_EVERY_MS);
      void sync().catch(() => undefined);
    },
    stop() {
      if (timer === null) return;
      (deps.clearInterval ?? ((t: unknown) => clearInterval(t as ReturnType<typeof setInterval>)))(timer);
      timer = null;
    },
    timers: () => (timer === null ? 0 : 1),
  };
}

export interface NextThing {
  title: string;
  at: number;
}

/** What the menu bar says: the next meeting or plan entry within 90 minutes, or nothing. */
export function menuBarTitle(next: NextThing | null, now: number): string {
  if (!next) return '';
  const minutes = Math.round((next.at - now) / 60_000);
  if (minutes > 90 || minutes < -1) return '';
  const name = next.title.length > 28 ? `${next.title.slice(0, 27)}…` : next.title;
  return minutes <= 0 ? `${name} now` : `${name} in ${minutes} min`;
}

/** The soonest of the next meeting and the plan's next entry. */
export function nextThing(
  view: {
    next?: { title: string; start: number };
    plan?: { entries: { title: string; at: number; kind: string }[]; status: string } | null;
  } | null,
  now: number,
): NextThing | null {
  if (!view) return null;
  const options: NextThing[] = [];
  if (view.next && view.next.start >= now - 60_000)
    options.push({ title: view.next.title, at: view.next.start });
  if (view.plan?.status === 'approved') {
    const e = view.plan.entries.find((x) => x.at >= now - 60_000 && x.kind === 'attend');
    if (e) options.push({ title: e.title, at: e.at });
  }
  return options.sort((a, b) => a.at - b.at)[0] ?? null;
}

/** Waits until the next minute boundary (plus a little), so the title changes as the clock does. */
export const msToNextMinute = (now: number) => 60_000 - (now % 60_000) + 250;

/**
 * The menu bar's next-thing title. One timer, re-armed on each minute boundary while on; none
 * while off.
 */
export function createMenuBarNext(deps: {
  enabled: () => boolean;
  read: () => Promise<Parameters<typeof nextThing>[0]>;
  setTitle: (title: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}) {
  const now = deps.now ?? Date.now;
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return t;
    });
  const clearTimer = deps.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  let last = '';

  async function update() {
    timer = null;
    if (!deps.enabled()) {
      if (last) deps.setTitle((last = ''));
      return;
    }
    const view = await deps.read().catch(() => null);
    const title = menuBarTitle(nextThing(view, now()), now());
    if (title !== last) deps.setTitle((last = title));
    timer = setTimer(() => void update(), msToNextMinute(now()));
  }

  return {
    poke() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      void update();
    },
    stop() {
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
    timers: () => (timer === null ? 0 : 1),
  };
}

/** A meeting notification's route carries its short ref: `meeting/<ref>`. */
export const meetingRefOf = (route: string | undefined) =>
  route?.startsWith('meeting/') ? route.slice('meeting/'.length) : undefined;
