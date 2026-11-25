import type { OpenedEditor } from '@strukt/shared/browser';
import { create } from 'zustand';

/**
 * The editor pool (D4.3). The active space's editor frame plus the most recent ones stay loaded
 * ("warm"): switching between them only changes which frame is visible. How many is the
 * `memory.warmEditors` setting (two by default), read from the engine's governor status, so a
 * change applies without a restart. Older frames sleep: the iframe is removed, so its renderer
 * exits and the editor server frees its extension host after the reconnection grace time.
 * Waking one loads it again from its own storage.
 */
export const WARM_FRAMES = 2;
/** The most warm editors the setting allows. */
export const MAX_WARM_FRAMES = 8;

/** Moves `id` to the front of the most-recent-first `order`; returns what falls off the end. */
export function promote(
  order: readonly string[],
  id: string,
  warm: number = WARM_FRAMES,
): { order: string[]; slept: string[] } {
  const next = [id, ...order.filter((x) => x !== id)];
  return { order: next.slice(0, warm + 1), slept: next.slice(warm + 1) };
}

export type FrameStatus = 'opening' | 'booting' | 'ready' | 'error' | 'disconnected';

/** Why a frame is (re)loading, for the notice the slot shows meanwhile. */
export type FrameReason = 'start' | 'wake' | 'reconnect';

export interface PoolFrame {
  spaceId: string;
  title: string;
  status: FrameStatus;
  reason: FrameReason;
  /** What went wrong, for `error` and `disconnected`. */
  message?: string;
  opened?: OpenedEditor;
  /** Bumped on every (re)load; part of the iframe's key. */
  attempt: number;
  /** The workbench has drawn (from its saved layout), though extensions may still be starting. */
  initialized?: boolean;
}

/**
 * Whether a frame is on screen. A first start stays hidden behind its notice until the
 * workbench is restored; a waking or reconnecting one shows as soon as it has drawn, under the
 * "Waking language servers…" notice, like the mock.
 */
export const frameVisible = (frame: PoolFrame, active: string | null): boolean =>
  frame.spaceId === active &&
  (frame.status === 'ready' ||
    (frame.status === 'booting' && frame.reason !== 'start' && !!frame.initialized));

export interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export type TimingKind = 'switch' | 'wake' | 'start' | 'reconnect';

/** How long a frame took to show: a warm switch to paint, or a load to its restored workbench. */
export interface Timing {
  spaceId: string;
  kind: TimingKind;
  ms: number;
  /**
   * For loads, when each step finished (ms since the request): the server answered
   * (`opened`), the frame's script ran (`script`), the workbench drew (`initialized`).
   */
  phases?: Partial<Record<'opened' | 'script' | 'initialized', number>>;
}

type Pending = { kind: TimingKind; at: number; phases?: Timing['phases'] };

/** A frame's editor, for Strukt's activity bar and status bar. */
export interface EditorState {
  view: string | null;
  cursor: { line: number; column: number } | null;
  language: string | null;
  problems: { errors: number; warnings: number };
}

/** Narrows an untrusted `strukt-editor-state` message. */
export function parseEditorState(data: unknown): EditorState | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const m = data as Record<string, unknown>;
  if (m.type !== 'strukt-editor-state') return undefined;
  const view = typeof m.view === 'string' && /^[\w.-]{1,100}$/.test(m.view) ? m.view : null;
  const c = m.cursor as Record<string, unknown> | null;
  const cursor =
    c && Number.isInteger(c.line) && Number.isInteger(c.column)
      ? { line: c.line as number, column: c.column as number }
      : null;
  const language = typeof m.language === 'string' && /^[\w.+-]{1,60}$/.test(m.language) ? m.language : null;
  const p = (m.problems ?? {}) as Record<string, unknown>;
  const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
  return { view, cursor, language, problems: { errors: count(p.errors), warnings: count(p.warnings) } };
}

/** True when two editor states say the same thing (the frame may repeat itself). */
export function sameEditorState(a: EditorState | undefined, b: EditorState): boolean {
  return (
    !!a &&
    a.view === b.view &&
    a.language === b.language &&
    a.cursor?.line === b.cursor?.line &&
    a.cursor?.column === b.cursor?.column &&
    a.problems.errors === b.problems.errors &&
    a.problems.warnings === b.problems.warnings
  );
}

export type Milestone = 'script' | 'initialized' | 'restored' | 'eventually' | 'shown' | 'error';

interface PoolState {
  /** Loaded frames, most recent first. At most 1 + `warm`. */
  order: string[];
  /** Frames kept loaded besides the active one (the `memory.warmEditors` setting). */
  warm: number;
  /** A new warm count: fewer puts the oldest extra frames to sleep now; more keeps the next ones. */
  setWarm(warm: number): void;
  frames: Record<string, PoolFrame>;
  /** Spaces whose frame went to sleep; opening one again says it is waking. */
  slept: string[];
  /** The space whose editor slot is on screen, if any. */
  active: string | null;
  /**
   * Memory is tight (the engine's `governor.editors` event): only the active frame stays
   * loaded; the warm ones sleep until memory is OK again.
   */
  tight: boolean;
  /** While memory is tight, how many frames besides the active one stay loaded. */
  tightWarm: number;
  /** `priority` spaces are the last to sleep: they stay before the more recent others. */
  setTight(tight: boolean, keptWarm?: number, priority?: ReadonlySet<string>): void;
  /** Where the slot was last seen in the window; frames are laid over it (hidden ones too). */
  rect: Rect | null;
  /** The editor server generation the frames are connected to. */
  generation: number | null;
  /** The latest timings, newest last. */
  timings: Timing[];
  /** What each frame last said about its editor: side view, cursor, language, problems. */
  editorState: Record<string, EditorState>;
  setEditorState(spaceId: string, state: EditorState): void;
  /** Started switches and loads, by space: when they started (the window's clock) and what kind. */
  pending: Record<string, Pending>;
  show(spaceId: string, title: string): void;
  hide(spaceId: string): void;
  setRect(rect: Rect | null): void;
  retry(spaceId: string): void;
  /**
   * A frame reported a milestone. It is timed when the window gets it, on the window's own clock:
   * a frame's clock can't be compared with the window's (see `now`).
   */
  milestone(spaceId: string, milestone: Milestone, detail?: string): void;
  /** The editor server restarted: every frame loads again with the new port and token. */
  reconnectAll(generation?: number): void;
  /**
   * Background installs ended at `revision`: frames opened before (at a lower revision) load
   * again to pick up the new extensions. Frames opened since already have them and stay as
   * they are, with your tabs.
   */
  reloadForExtensions(revision: number): void;
  /** The editor server stopped: frames say so until you reconnect. */
  disconnectAll(message: string): void;
  reset(): void;
}

/**
 * The window's monotonic clock, for every timing the pool takes. Never a time from a frame: each
 * process's `performance.timeOrigin + performance.now()` drifts from the wall clock as the
 * process ages (about 10 ms an hour on a Mac), so a frame loaded after the window had run for
 * hours read every switch 30 to 60 ms slower than it was (the 23 November soak).
 */
const now = () => performance.now();
const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

/** Electron prefixes IPC errors with the channel; show only what happened. */
export const cleanMessage = (message: string): string =>
  message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const initial = {
  order: [] as string[],
  frames: {} as Record<string, PoolFrame>,
  slept: [] as string[],
  active: null as string | null,
  tight: false,
  tightWarm: 0,
  warm: WARM_FRAMES,
  rect: null as Rect | null,
  generation: null as number | null,
  timings: [] as Timing[],
  pending: {} as Record<string, Pending>,
  editorState: {} as Record<string, EditorState>,
};

export const useEditorPool = create<PoolState>()((set, get) => {
  function patch(spaceId: string, change: Partial<PoolFrame>) {
    set((s) => {
      const frame = s.frames[spaceId];
      return frame ? { frames: { ...s.frames, [spaceId]: { ...frame, ...change } } } : {};
    });
  }

  function record(spaceId: string, kinds: TimingKind[], at: number) {
    const started = get().pending[spaceId];
    if (!started || !kinds.includes(started.kind)) return;
    const pending = { ...get().pending };
    delete pending[spaceId];
    const timing: Timing = {
      spaceId,
      kind: started.kind,
      ms: Math.max(0, Math.round(at - started.at)),
      ...(started.phases ? { phases: started.phases } : {}),
    };
    set((s) => ({ pending, timings: [...s.timings, timing].slice(-50) }));
  }

  /** Notes when a load step finished, for the timing it ends up in. */
  function mark(spaceId: string, phase: keyof NonNullable<Timing['phases']>, at: number) {
    const started = get().pending[spaceId];
    if (!started || started.kind === 'switch') return;
    const phases = { ...started.phases, [phase]: Math.max(0, Math.round(at - started.at)) };
    set((s) => ({ pending: { ...s.pending, [spaceId]: { ...started, phases } } }));
  }

  /** Asks the app for the space's editor (the engine starts the server if needed). */
  function load(spaceId: string, reason: FrameReason) {
    const frame = get().frames[spaceId];
    if (!frame) return;
    const attempt = frame.attempt + 1;
    patch(spaceId, {
      status: 'opening',
      reason,
      attempt,
      message: undefined,
      opened: undefined,
      initialized: false,
    });
    set((s) => ({ pending: { ...s.pending, [spaceId]: { kind: reason, at: now() } } }));
    const api = bridge();
    if (!api) return;
    api.openEditor(spaceId).then(
      (opened) => {
        if (get().frames[spaceId]?.attempt !== attempt) return;
        mark(spaceId, 'opened', now());
        patch(spaceId, { status: 'booting', opened });
        set({ generation: opened.generation });
      },
      (error: unknown) => {
        if (get().frames[spaceId]?.attempt !== attempt) return;
        patch(spaceId, {
          status: 'error',
          message: error instanceof Error ? cleanMessage(error.message) : String(error),
        });
      },
    );
  }

  return {
    ...initial,

    show(spaceId, title) {
      const s = get();
      const { order, slept } = promote(s.order, spaceId, s.tight ? Math.min(s.tightWarm, s.warm) : s.warm);
      const frames = { ...s.frames };
      for (const id of slept) delete frames[id];
      const known = s.frames[spaceId];
      const wasAsleep = s.slept.includes(spaceId);
      const pending = { ...s.pending };
      for (const id of slept) delete pending[id];
      if (known && known.status === 'ready') pending[spaceId] = { kind: 'switch', at: now() };
      set({
        order,
        frames: known
          ? frames
          : { ...frames, [spaceId]: { spaceId, title, status: 'opening', reason: 'start', attempt: 0 } },
        slept: [...s.slept.filter((id) => id !== spaceId && !slept.includes(id)), ...slept],
        active: spaceId,
        pending,
      });
      if (!known) load(spaceId, wasAsleep ? 'wake' : 'start');
    },

    setTight(tight, keptWarm = 0, priority = new Set()) {
      const s = get();
      const kept = tight ? Math.max(0, Math.min(keptWarm, s.warm)) : 0;
      if (s.tight === tight && s.tightWarm === kept) return;
      if (!tight) return set({ tight, tightWarm: 0 });
      // Keep the frame you're in (or the newest when none is on screen) and the `kept` most
      // recent others, priority spaces first.
      const keep = s.active ?? s.order[0];
      const others = [
        ...s.order.filter((id) => id !== keep && priority.has(id)),
        ...s.order.filter((id) => id !== keep && !priority.has(id)),
      ];
      const stay = new Set([keep, ...others.slice(0, kept)]);
      const slept = s.order.filter((id) => !stay.has(id));
      const frames = { ...s.frames };
      const pending = { ...s.pending };
      for (const id of slept) {
        delete frames[id];
        delete pending[id];
      }
      set({
        tight,
        tightWarm: kept,
        order: s.order.filter((id) => stay.has(id)),
        frames,
        pending,
        slept: [...s.slept.filter((id) => !slept.includes(id)), ...slept],
      });
    },

    setWarm(value) {
      const warm = Math.max(0, Math.min(MAX_WARM_FRAMES, Math.floor(value)));
      const s = get();
      if (!Number.isFinite(warm) || s.warm === warm) return;
      if (s.order.length <= warm + 1) return set({ warm });
      // Fewer: keep the frame you're in and the most recent others; the rest sleep now.
      const keep = s.active && s.order.includes(s.active) ? s.active : s.order[0]!;
      const rest = s.order.filter((id) => id !== keep);
      const order = [keep, ...rest.slice(0, warm)];
      const slept = rest.slice(warm);
      const frames = { ...s.frames };
      const pending = { ...s.pending };
      for (const id of slept) {
        delete frames[id];
        delete pending[id];
      }
      set({
        warm,
        order: s.order.filter((id) => order.includes(id)),
        frames,
        pending,
        slept: [...s.slept.filter((id) => !slept.includes(id)), ...slept],
      });
    },

    hide(spaceId) {
      if (get().active === spaceId) set({ active: null });
    },

    setRect(rect) {
      set({ rect });
    },

    retry(spaceId) {
      load(spaceId, get().frames[spaceId]?.status === 'disconnected' ? 'reconnect' : 'start');
    },

    milestone(spaceId, milestone, detail) {
      const frame = get().frames[spaceId];
      if (!frame) return;
      const at = now();
      if (milestone === 'script' || milestone === 'initialized') mark(spaceId, milestone, at);
      if (milestone === 'initialized' && frame.status === 'booting') {
        patch(spaceId, { initialized: true });
      } else if (milestone === 'restored' && frame.status === 'booting') {
        patch(spaceId, { status: 'ready' });
        record(spaceId, ['start', 'wake', 'reconnect'], at);
      } else if (milestone === 'shown') {
        record(spaceId, ['switch'], at);
      } else if (milestone === 'error' && frame.status === 'booting') {
        patch(spaceId, { status: 'error', message: detail ?? "The editor didn't start." });
      }
    },

    reconnectAll(generation) {
      if (generation !== undefined) set({ generation });
      for (const id of get().order) load(id, 'reconnect');
    },

    reloadForExtensions(revision) {
      for (const id of get().order) {
        const opened = get().frames[id]?.opened;
        if (opened && (opened.extensionsRevision ?? 0) < revision) load(id, 'reconnect');
      }
    },

    disconnectAll(message) {
      for (const id of get().order) {
        const frame = get().frames[id];
        if (frame && frame.status !== 'disconnected') {
          patch(id, { status: 'disconnected', message, opened: undefined });
        }
      }
      set({ generation: null });
    },

    setEditorState(spaceId, state) {
      // Nothing changed: no new object, so nothing re-renders.
      if (sameEditorState(get().editorState[spaceId], state)) return;
      set((s) => ({ editorState: { ...s.editorState, [spaceId]: state } }));
    },

    reset() {
      set({ ...initial });
    },
  };
});
