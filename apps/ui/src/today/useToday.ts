/**
 * Today in the app (ADR 0078): the day as the engine reads it, re-read when the plan, the
 * calendars or focus change. Nothing here acts by itself: Approve, Create, Reply and End the day
 * each follow their own confirm on screen.
 */
import type { BridgeEvent } from '@strukt/shared/browser';
import { create } from 'zustand';
import { useWorkspace } from '../data/workspace';

export type Need = 'answer' | 'review' | 'fix' | 'start' | 'read';

export interface TodayItem {
  key: string;
  title: string;
  needs: Need;
  blocking: boolean;
  since: number;
  spaceId?: string;
  url?: string;
  reviewRequest?: boolean;
  sources: { kind: string; id: string; label?: string; url?: string }[];
}

export interface MeetingLink {
  ref: string;
  kind: 'ticket' | 'pr' | 'issue' | 'space';
  label: string;
  url?: string;
  addedBy: 'auto' | 'you';
}

export interface PlanEntry {
  id: string;
  kind: 'attend' | 'start';
  ref: string;
  title: string;
  at: number;
  minutes: number;
  reason: 'free_block' | 'before_meeting' | 'after_meeting';
}

export interface BriefMeeting {
  uid: string;
  title: string;
  start: number;
  end: number;
  time: string;
  allDay: boolean;
  joinUrl?: string;
  links: MeetingLink[];
  declined: boolean;
  people?: number;
  place?: string;
  block?: boolean;
}

export type SetupCardId = 'calendar' | 'calendar_error' | 'mentions' | 'github';

export interface TodayView {
  enabled: boolean;
  date: string;
  brief: {
    greeting: string;
    headline: string;
    meetings: BriefMeeting[];
    focusMinutes: number;
    items: TodayItem[];
    itemCount: number;
    overnight: string | null;
    seed?: { ref: string; title: string };
    dayOff: boolean;
    staleCalendarMs?: number;
  };
  plan: {
    date: string;
    status: 'proposed' | 'approved' | 'stale' | 'expired';
    entries: PlanEntry[];
    difference?: string[];
    held?: { entryId: string; reason: string }[];
  } | null;
  blocks: { start: number; end: number; minutes: number }[];
  next?: { uid: string; title: string; start: number; end: number; joinUrl?: string; links: MeetingLink[] };
  calendars: number;
  /** The engine's clock when the view was read. */
  now?: number;
  calendar?: { name?: string; syncedAt?: number; error?: string };
  setup?: { id: SetupCardId; title: string; body: string }[];
  evening?: boolean;
}

export interface FocusStatus {
  current: { id: string; startedAt: number; endsAt: number; held: number } | null;
}

const bridgeOf = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const live = () => useWorkspace.getState().source === 'engine' && Boolean(bridgeOf());

const RELOAD_ON = new Set([
  'today.brief_ready',
  'today.plan_approved',
  'today.plan_stale',
  'today.start_held',
  'today.end_day_offered',
  'calendar.synced',
  'focus.started',
  'focus.ended',
  'inbox.added',
  'inbox.answered',
  'space.status_changed',
]);

interface TodayState {
  view: TodayView | null;
  /** The engine's clock minus this window's, so countdowns use the engine's time. */
  skew: number;
  focus: FocusStatus | null;
  error: string | null;
  /** End the day was offered today (its time came). */
  endDayOffered: boolean;
  load(): Promise<void>;
  approve(): Promise<void>;
  change(entryId: string, change: { minutes?: number; remove?: boolean }): Promise<void>;
  snooze(key: string): Promise<void>;
  dismiss(key: string): Promise<void>;
  startFocus(minutes: number): Promise<void>;
  stopFocus(): Promise<void>;
  follow(): () => void;
}

export const useToday = create<TodayState>((set, get) => ({
  view: null,
  skew: 0,
  focus: null,
  error: null,
  endDayOffered: false,
  async load() {
    if (!live()) return;
    try {
      const [view, focus] = await Promise.all([
        bridgeOf()!.query<TodayView>('today.view'),
        bridgeOf()!.query<FocusStatus>('focus.status'),
      ]);
      set({ view, focus, error: null, skew: view.now !== undefined ? view.now - Date.now() : 0 });
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    }
  },
  async approve() {
    await bridgeOf()?.write('today.approve', {});
    await get().load();
  },
  async change(entryId, change) {
    await bridgeOf()?.write('today.change', { entryId, ...change });
    await get().load();
  },
  async snooze(key) {
    await bridgeOf()?.write('today.snooze', { key, minutes: 60 });
    await get().load();
  },
  async dismiss(key) {
    await bridgeOf()?.write('today.dismiss', { key });
    await get().load();
  },
  async startFocus(minutes) {
    await bridgeOf()?.write('focus.start', { minutes });
    await get().load();
  },
  async stopFocus() {
    await bridgeOf()?.write('focus.stop', {});
    await get().load();
  },
  follow() {
    const off = bridgeOf()?.onEngineEvent?.((e: BridgeEvent) => {
      if (e.type === 'today.end_day_offered') set({ endDayOffered: true });
      if (RELOAD_ON.has(e.type)) void get().load();
    });
    return () => off?.();
  },
}));

/** Minutes as people say them. */
export const minutesText = (m: number) =>
  m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
export const clockTime = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

export const NEED_LABEL: Record<Need, string> = {
  answer: 'Answer',
  review: 'Review',
  fix: 'Fix',
  start: 'Start',
  read: 'Read',
};
