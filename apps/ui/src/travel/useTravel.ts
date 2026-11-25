import type { BridgeEvent, BridgeQuery, BridgeWrite } from '@strukt/shared/browser';
import { create } from 'zustand';
import { useWorkspace } from '../data/workspace';

export type TravelMode = 'normal' | 'low_bandwidth' | 'offline';

export type TurnHold =
  /** Memory is short; Strukt's own next step waits (the governor's layer 6). */
  | { reason: 'memory'; level: 'critical' | 'emergency' }
  | { reason: 'offline' }
  /** Pace work by memory is off and every work slot is in use: it waits its place in line. */
  | { reason: 'slot'; place: number; waiting: number }
  | {
      reason: 'usage_limit';
      provider: string;
      limit: string;
      until: number;
      resetsAt: number | null;
      unlimited: boolean;
    }
  /** A monthly AI budget is reached and set to hold new turns. */
  | {
      reason: 'budget';
      scope: 'app' | 'project';
      projectId?: string;
      limitUsd: number;
      spentUsd: number;
    };

export interface UsageLimit {
  id: string;
  provider: string;
  limit: string;
  message: string;
  resetsAt: number | null;
  retryAt: number;
  unlimited: boolean;
  since: number;
}

/** travel.status, as the engine sends it. */
export interface TravelStatus {
  mode: TravelMode;
  offline: boolean;
  lowBandwidth: boolean;
  connectivity: {
    online: boolean;
    since: number;
    checkedAt: number | null;
    lastOkAt: number | null;
    timeouts: number;
    watching: boolean;
  };
  suggestion: { kind: 'low_bandwidth'; text: string } | null;
  outbox: number;
  limits: UsageLimit[];
  held: { spaceId: string; hold: TurnHold | null }[];
  dataAge: { work: number | null; spaces: number | null; reviews: number | null };
  paused: { name: string; paused: 'offline' | 'low_bandwidth' }[];
}

export interface OutboxItem {
  id: string;
  kind: string;
  spaceId: string | null;
  title: string;
  detail: string;
  state: 'waiting' | 'sending' | 'sent' | 'failed' | 'unsure' | 'discarded';
  attempts: number;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  sentAt: number | null;
  action: 'send' | 'again' | null;
}

export interface PrepareReport {
  at: number;
  ok: boolean;
  spaces: {
    spaceId: string;
    title: string;
    items: { check: 'ticket' | 'dependencies' | 'base' | 'references'; ok: boolean | null; text: string }[];
  }[];
}

const NORMAL: TravelStatus = {
  mode: 'normal',
  offline: false,
  lowBandwidth: false,
  connectivity: { online: true, since: 0, checkedAt: null, lastOkAt: null, timeouts: 0, watching: false },
  suggestion: null,
  outbox: 0,
  limits: [],
  held: [],
  dataAge: { work: null, spaces: null, reviews: null },
  paused: [],
};

/** Engine events that change what Travel mode shows. */
const EVENTS = /^(travel|outbox|usage)\./;

interface TravelState {
  status: TravelStatus;
  outbox: OutboxItem[];
  report: PrepareReport | null;
  preparing: boolean;
  outboxOpen: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  setOutboxOpen: (open: boolean) => void;
  setLowBandwidth: (on: boolean) => Promise<void>;
  dismissSuggestion: () => Promise<void>;
  check: () => Promise<void>;
  prepare: () => Promise<void>;
  catchUp: () => Promise<void>;
  send: (id: string, again?: boolean) => Promise<OutboxItem | null>;
  discard: (id: string) => Promise<void>;
  carryOn: (provider: string) => Promise<void>;
  /** Starts polling and listening to engine events; returns a stop function. */
  start: () => () => void;
}

const bridgeOf = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const live = () => Boolean(bridgeOf()) && useWorkspace.getState().source === 'engine';
const message = (e: unknown) =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);

async function read<T>(path: BridgeQuery, input?: unknown): Promise<T | null> {
  return live() ? bridgeOf()!.query<T>(path, input) : null;
}

/** Connection, low-bandwidth mode, the Outbox and usage limits, from the engine. */
export const useTravel = create<TravelState>()((set, get) => {
  async function act<T>(path: BridgeWrite, input: unknown): Promise<T | null> {
    if (!live()) {
      set({ error: 'Open Strukt connected to its engine to do that.' });
      return null;
    }
    try {
      const out = await bridgeOf()!.write<T>(path, input);
      set({ error: null });
      return out;
    } catch (e) {
      set({ error: message(e) });
      return null;
    } finally {
      void get().refresh();
    }
  }

  return {
    status: NORMAL,
    outbox: [],
    report: null,
    preparing: false,
    outboxOpen: false,
    error: null,
    refresh: async () => {
      if (!live()) return;
      const [status, outbox, report] = await Promise.allSettled([
        read<TravelStatus>('travel.status'),
        read<OutboxItem[]>('outbox.list', {}),
        read<PrepareReport | null>('travel.lastPrepare'),
      ]);
      set({
        ...(status.status === 'fulfilled' && status.value ? { status: status.value } : {}),
        ...(outbox.status === 'fulfilled' && outbox.value ? { outbox: outbox.value } : {}),
        ...(report.status === 'fulfilled' ? { report: report.value } : {}),
      });
    },
    setOutboxOpen: (outboxOpen) => {
      set({ outboxOpen, error: null });
      if (outboxOpen) void get().refresh();
    },
    setLowBandwidth: async (on) => void (await act('travel.setLowBandwidth', { on })),
    dismissSuggestion: async () => void (await act('travel.dismissSuggestion', {})),
    // The check answers at once; its result comes as a travel event (or the next poll).
    check: async () => void (await act('travel.check', { wait: false })),
    catchUp: async () => void (await act('travel.catchUp', {})),
    prepare: async () => {
      set({ preparing: true });
      const report = await act<PrepareReport>('travel.prepare', {});
      set({ preparing: false, ...(report ? { report } : {}) });
    },
    send: (id, again) => act<OutboxItem>('outbox.send', again ? { id, again } : { id }),
    discard: async (id) => void (await act('outbox.discard', { id })),
    carryOn: async (provider) => void (await act('limits.carryOn', { provider })),
    start: () => {
      void get().refresh();
      const timer = setInterval(() => void get().refresh(), 5000);
      const off = bridgeOf()?.onEngineEvent?.((event: BridgeEvent) => {
        if (EVENTS.test(event.type)) void get().refresh();
      });
      return () => {
        clearInterval(timer);
        off?.();
      };
    },
  };
});

/** "14:05", for reset times. */
export const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** "3m", "2h": how long ago, as the shell writes ages. */
export function age(at: number | null, now = Date.now()): string {
  if (!at) return 'not yet';
  const m = Math.round((now - at) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}
