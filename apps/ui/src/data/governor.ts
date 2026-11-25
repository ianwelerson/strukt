import type { BridgeEvent } from '@strukt/shared/browser';
import { create } from 'zustand';
import { useEditorPool } from '../editor/pool';
import { useWorkspace } from './workspace';

export type Level = 'ok' | 'tight' | 'critical' | 'emergency';
export type TimelineWindow = '15m' | '1h' | '6h' | '24h';

/** governor.status, as the engine sends it. */
export interface GovernorStatus {
  at: number;
  memory: {
    total: number;
    free: number;
    swap: number;
    pressure: number;
    level: Level;
    thresholds: { startAt: number; tightBelow: number; criticalBelow: number; emergencyBelow: number };
  };
  slots: {
    mode: 'auto' | 'fixed';
    capacity: number;
    ceiling: number;
    fixed: number;
    used: number;
    running: { spaceId: string; title: string; slots: number; priority?: boolean }[];
    /** Spaces waiting for a work slot while pacing is off, in line order. Older engines leave it out. */
    waiting?: { spaceId: string; title: string; priority: boolean; since: number; place: number }[];
    waitingOnYou: number;
    memoryAllows: number;
    queuePaused: boolean;
    perProject: Record<string, number>;
  };
  heldBy: string | null;
  lastStartAt: number | null;
  frozen: { id: string; spaceId: string; label: string; bytes: number; since: number }[];
  /** Pace work by memory (ADR 0038). Older engines leave it out: on. */
  pacing?: boolean;
  editorsAsleep: boolean;
  editorsKeptWarm?: number;
  /** Editors kept loaded besides the active one (Settings › Memory); older engines leave it out. */
  warmEditors?: number;
  keepingAwake: boolean;
  spaceBytes: number;
  struktBytes: number;
  sampledAt: number | null;
  /** Spaces whose terminals use too much memory, heaviest first (ADR 0053). Older engines leave it out. */
  terminals?: HeavyTerminals[];
}

/** A space whose terminals and what runs in them use too much memory (ADR 0053). */
export interface HeavyTerminals {
  spaceId: string;
  bytes: number;
  /** The line it crossed. */
  limit: number;
  since: number;
  /** The heaviest processes, heaviest first. */
  processes: { pid: number; name: string; command: string; bytes: number }[];
}

export type GroupKind = 'agent' | 'tool' | 'server' | 'helper' | 'editor' | 'terminal' | 'strukt' | 'stray';

/** governor.processes: the last sample's groups. */
export interface Usage {
  at: number;
  groups: {
    id: string;
    spaceId: string | null;
    kind: GroupKind;
    label: string;
    protected: boolean;
    bytes: number;
    cpu: number;
    stopped: boolean;
  }[];
  spaces: { spaceId: string; bytes: number; cpu: number; frozen: number }[];
  struktBytes: number;
  spaceBytes: number;
}

export interface TimelinePoint {
  at: number;
  free: number;
  swap: number;
  level: Level;
}

export interface ActivityEvent {
  seq: number;
  at: number;
  type: string;
  subjectId: string | null;
  data: Record<string, unknown>;
}

export interface Timeline {
  points: TimelinePoint[];
  events: ActivityEvent[];
}

const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** What the shell shows in a plain browser or offline: the mock's numbers. */
const SAMPLE_STATUS: GovernorStatus = {
  at: 0,
  memory: {
    total: 32 * GB,
    free: 0.52,
    swap: 0.12,
    pressure: 1,
    level: 'ok',
    thresholds: { startAt: 0.45, tightBelow: 0.3, criticalBelow: 0.15, emergencyBelow: 0.08 },
  },
  slots: {
    mode: 'auto',
    capacity: 4,
    ceiling: 4,
    fixed: 2,
    // The sample sheet: Yearly price and Document the skills page work, Invite teammates sets up.
    used: 3,
    running: [
      { spaceId: 'yearly', title: 'Yearly price shown as monthly', slots: 1 },
      { spaceId: 'skills', title: 'Document the skills page', slots: 1 },
      { spaceId: 'invite', title: 'Invite teammates by email', slots: 1 },
    ],
    waitingOnYou: 2,
    memoryAllows: 1,
    queuePaused: false,
    perProject: {},
  },
  heldBy: null,
  lastStartAt: null,
  frozen: [],
  pacing: true,
  editorsAsleep: false,
  warmEditors: 2,
  keepingAwake: false,
  spaceBytes: 7.1 * GB,
  struktBytes: 310 * MB,
  sampledAt: null,
  // A dev server left running in a terminal of an idle space.
  terminals: [
    {
      spaceId: 'limits',
      bytes: 2.1 * GB,
      limit: 1.6 * GB,
      since: 0,
      processes: [
        { pid: 4120, name: 'node', command: 'node node_modules/.bin/next dev', bytes: 1.9 * GB },
        { pid: 4188, name: 'node', command: 'node node_modules/.bin/tsc --watch', bytes: 180 * MB },
      ],
    },
  ],
};

const sampleTimeline = (): Timeline => {
  const now = Date.now();
  const points: TimelinePoint[] = Array.from({ length: 61 }, (_, i) => {
    const dip = i > 30 && i < 38 ? (i < 34 ? (i - 30) * 9 : (38 - i) * 9) : 0;
    const free = (58 + Math.sin(i / 5) * 6 - dip - (i > 44 ? 6 : 0)) / 100;
    return { at: now - (60 - i) * 60_000, free, swap: 0.12, level: free < 0.3 ? 'tight' : 'ok' };
  });
  return { points, events: [] };
};

interface GovernorState {
  status: GovernorStatus;
  usage: Usage | null;
  timeline: Timeline;
  window: TimelineWindow;
  source: 'sample' | 'engine';
  /** Idle editors sleep while memory is tight (the engine's `governor.editors` event). */
  editorsAsleep: boolean;
  /** When you stopped each space's terminals: its mark waits for a newer sample. */
  terminalsStopped: Record<string, number>;
  error?: string;
  refresh: () => Promise<void>;
  /** Processes and the timeline, for Activity while it is open. */
  refreshActivity: () => Promise<void>;
  setWindow: (window: TimelineWindow) => void;
  setSlots: (change: {
    mode?: 'auto' | 'fixed';
    ceiling?: number;
    fixed?: number;
    paused?: boolean;
  }) => Promise<void>;
  /** Pace work by memory on or off (ADR 0038). The window asks before turning it off. */
  setPacing: (on: boolean) => Promise<void>;
  /** Starts polling and listening to engine events; returns a stop function. */
  start: () => () => void;
}

/** Priority spaces keep their editor loaded longest when memory is tight (ADR 0038). */
const prioritySpaces = () =>
  new Set(
    useWorkspace
      .getState()
      .spaces.filter((s) => s.priority)
      .map((s) => s.id),
  );

/** Whether the engine paces work by memory; older engines that don't say do. */
export const pacingOn = (status: Pick<GovernorStatus, 'pacing'>) => status.pacing !== false;

const bridgeOf = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const live = () => Boolean(bridgeOf()) && useWorkspace.getState().source === 'engine';

/** Memory, slots and processes from the engine's governor; the mock's numbers when offline. */
export const useGovernor = create<GovernorState>()((set, get) => ({
  status: SAMPLE_STATUS,
  usage: null,
  timeline: sampleTimeline(),
  window: '1h',
  source: 'sample',
  editorsAsleep: false,
  terminalsStopped: {},
  refresh: async () => {
    if (!live()) return;
    try {
      const status = await bridgeOf()!.query<GovernorStatus>('governor.status');
      set({ status, source: 'engine', editorsAsleep: status.editorsAsleep, error: undefined });
      useEditorPool.getState().setTight(status.editorsAsleep, status.editorsKeptWarm ?? 0, prioritySpaces());
      if (status.warmEditors !== undefined) useEditorPool.getState().setWarm(status.warmEditors);
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    }
  },
  refreshActivity: async () => {
    if (!live()) return;
    const bridge = bridgeOf()!;
    const [usage, timeline] = await Promise.allSettled([
      bridge.query<Usage | null>('governor.processes'),
      bridge.query<Timeline>('governor.timeline', { window: get().window }),
    ]);
    set({
      ...(usage.status === 'fulfilled' ? { usage: usage.value } : {}),
      ...(timeline.status === 'fulfilled' ? { timeline: timeline.value } : {}),
    });
  },
  setWindow: (window) => {
    set({ window });
    void get().refreshActivity();
  },
  setSlots: async (change) => {
    const bridge = bridgeOf();
    if (!bridge || !live()) {
      // Offline: change the sample so the control still answers.
      const s = get().status.slots;
      const mode = change.mode ?? s.mode;
      const ceiling = change.ceiling ?? s.ceiling;
      const fixed = change.fixed ?? s.fixed;
      set({
        status: {
          ...get().status,
          slots: {
            ...s,
            mode,
            ceiling,
            fixed,
            capacity: mode === 'auto' ? ceiling : fixed,
            queuePaused: change.paused ?? s.queuePaused,
          },
        },
      });
      return;
    }
    try {
      await bridge.write('governor.setSlots', change);
      await get().refresh();
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    }
  },
  setPacing: async (on) => {
    const bridge = bridgeOf();
    if (!bridge || !live()) {
      set({ status: { ...get().status, pacing: on } });
      return;
    }
    try {
      await bridge.write('governor.setPacing', { on });
      await get().refresh();
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    }
  },
  start: () => {
    void get().refresh();
    const timer = setInterval(() => void get().refresh(), 5000);
    const off = bridgeOf()?.onEngineEvent?.((event: BridgeEvent) => {
      if (event.type === 'governor.editors') {
        // Tight memory: the editor pool keeps only the frame you're in.
        set({ editorsAsleep: Boolean(event.data.asleep) });
        useEditorPool
          .getState()
          .setTight(Boolean(event.data.asleep), Number(event.data.keptWarm ?? 0) || 0, prioritySpaces());
      }
      void get().refresh();
    });
    return () => {
      clearInterval(timer);
      off?.();
    };
  },
}));

/** Whether a mark still counts: a space whose terminals you stopped waits for the next sample. */
const markShown = (state: Pick<GovernorState, 'status' | 'terminalsStopped'>, t: HeavyTerminals) => {
  const stopped = state.terminalsStopped[t.spaceId];
  return stopped === undefined || (state.status.sampledAt ?? 0) > stopped;
};

/** The space's heavy terminals, if its terminals use too much memory now. */
export const useHeavyTerminals = (spaceId: string): HeavyTerminals | undefined =>
  useGovernor((s) => s.status.terminals?.find((t) => t.spaceId === spaceId && markShown(s, t)));

/** The heaviest space's terminals, for the status bar. */
export const useHeaviestTerminals = (): HeavyTerminals | undefined =>
  useGovernor((s) => s.status.terminals?.find((t) => markShown(s, t)));

/** "Terminals use 2.1 GB": what the mark on a space says. */
export const heavyTerminalsText = (t: Pick<HeavyTerminals, 'bytes'>) => `Terminals use ${bytes(t.bytes)}`;

/**
 * Stops a space's terminals and what runs in them (ADR 0053), after you confirmed. The mark goes
 * at once and stays away until the engine's next sample. Offline it only clears the mark.
 */
export async function stopSpaceTerminals(spaceId: string): Promise<void> {
  if (live()) await bridgeOf()!.write('editor.stopTerminals', { spaceId });
  const st = useGovernor.getState();
  useGovernor.setState({ terminalsStopped: { ...st.terminalsStopped, [spaceId]: Date.now() } });
}

/** "52%" from a share. */
export const percent = (share: number) => `${Math.round(share * 100)}%`;

/** Bytes as the mock writes them: "1.9 GB", "420 MB". */
export function bytes(n: number): string {
  if (n >= GB) return `${(n / GB).toFixed(1)} GB`;
  return `${Math.max(0, Math.round(n / MB))} MB`;
}

/** The kernel's pressure in plain words. */
export const pressureWord = (p: number) => (p >= 4 ? 'critical' : p >= 2 ? 'warning' : 'normal');

/** The tone for a memory level. */
export const levelTone = (level: Level) =>
  level === 'ok' ? 'green' : level === 'tight' ? 'yellow' : ('red' as const);
