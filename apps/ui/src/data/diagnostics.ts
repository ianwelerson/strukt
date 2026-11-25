import type { BridgeEvent, DiagnosticsStatus, SwitchKind, WindowReport } from '@strukt/shared/browser';
import { useEditorPool, type Timing } from '../editor/pool';

/**
 * The window's part of local diagnostics (ADR 0033). While the engine records, the window
 * counts its long tasks and stalled frames, its DOM nodes, heap and listeners, space switches,
 * round trips to the engine and the app's processes, and sends the numbers once per sample.
 * Off, nothing is observed or sent. Numbers and fixed names only: no text from the page.
 */

let stopReporting: (() => void) | null = null;

type Listener = EventListenerOrEventListenerObject;
type ListenerOptions = boolean | EventListenerOptions | undefined;
type AddOptions = boolean | AddEventListenerOptions | undefined;

const captureOf = (o: ListenerOptions) => (typeof o === 'boolean' ? o : o?.capture === true);

/**
 * Counts the event listeners alive now that were added while counting. A listener is a target,
 * a type, a callback and capture, as the DOM sees it: adding the same one twice counts once, and
 * only a removal of a listener it saw added is subtracted, so the count never goes below the real
 * live count or below zero (F-003). Listeners leave the count when an abort signal removes them,
 * when their target is collected, and are not counted at all when added `once`, since the DOM
 * removes those itself where nothing can see it.
 */
export function createListenerCounter() {
  let live = 0;
  interface Entry {
    /** Kept apart from the target, so the registry never keeps the target alive. */
    held: { n: number };
    keys: Map<string, Map<Listener, Set<boolean>>>;
  }
  const byTarget = new WeakMap<EventTarget, Entry>();
  const gone =
    typeof FinalizationRegistry !== 'undefined'
      ? new FinalizationRegistry<{ n: number }>((held) => {
          live -= held.n;
          held.n = 0;
        })
      : null;
  const forget = (target: EventTarget, type: string, listener: Listener, capture: boolean): void => {
    const entry = byTarget.get(target);
    const set = entry?.keys.get(type)?.get(listener);
    if (!entry || !set?.delete(capture)) return;
    if (!set.size) entry.keys.get(type)!.delete(listener);
    entry.held.n--;
    live--;
  };
  return {
    added(target: EventTarget, type: string, listener: Listener | null, options?: AddOptions): void {
      if (!listener) return;
      if (typeof options === 'object' && (options.once || options.signal?.aborted)) return;
      const capture = captureOf(options);
      let entry = byTarget.get(target);
      if (!entry) {
        entry = { held: { n: 0 }, keys: new Map() };
        byTarget.set(target, entry);
        gone?.register(target, entry.held);
      }
      let types = entry.keys.get(type);
      if (!types) entry.keys.set(type, (types = new Map()));
      let set = types.get(listener);
      if (!set) types.set(listener, (set = new Set()));
      if (set.has(capture)) return;
      set.add(capture);
      entry.held.n++;
      live++;
      const signal = typeof options === 'object' ? options.signal : undefined;
      signal?.addEventListener('abort', () => forget(target, type, listener, capture), { once: true });
    },
    removed(target: EventTarget, type: string, listener: Listener | null, options?: ListenerOptions): void {
      if (listener) forget(target, type, listener, captureOf(options));
    },
    get count(): number {
      return Math.max(0, live);
    },
  };
}

/** Event listeners alive now that were added while recording (see `createListenerCounter`). */
const listenerCount = createListenerCounter();
let listenersPatched = false;

function countListeners(): void {
  if (listenersPatched || typeof EventTarget === 'undefined') return;
  listenersPatched = true;
  const proto = EventTarget.prototype;
  const add = proto.addEventListener;
  const remove = proto.removeEventListener;
  proto.addEventListener = function (this: EventTarget, ...args: Parameters<typeof add>) {
    if (stopReporting) listenerCount.added(this, args[0], args[1], args[2]);
    return add.apply(this, args);
  };
  proto.removeEventListener = function (this: EventTarget, ...args: Parameters<typeof remove>) {
    listenerCount.removed(this, args[0], args[1], args[2]);
    return remove.apply(this, args);
  };
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const at = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] ?? 0;

/** Switch timings by kind: count, middle, slow end and slowest. */
export function switchStats(timings: readonly Timing[]): WindowReport['switches'] {
  const by = new Map<SwitchKind, number[]>();
  for (const t of timings) by.set(t.kind, [...(by.get(t.kind) ?? []), t.ms]);
  return [...by.entries()].map(([kind, list]) => {
    const sorted = [...list].sort((a, b) => a - b);
    return {
      kind,
      count: list.length,
      p50: r1(at(sorted, 0.5)),
      p95: r1(at(sorted, 0.95)),
      max: r1(sorted.at(-1) ?? 0),
    };
  });
}

interface Counters {
  longTasks: { count: number; totalMs: number; maxMs: number };
  frames: { stalls: number; maxMs: number };
}

/** Starts observing and reporting every `intervalMs`. Returns the stop. */
export function startReporting(intervalMs: number): () => void {
  stopReporting?.();
  const bridge = window.strukt;
  if (!bridge) return () => {};
  countListeners();
  let counters: Counters = { longTasks: { count: 0, totalMs: 0, maxMs: 0 }, frames: { stalls: 0, maxMs: 0 } };
  const observers: PerformanceObserver[] = [];
  const supported =
    typeof PerformanceObserver !== 'undefined' ? (PerformanceObserver.supportedEntryTypes ?? []) : [];
  const observe = (type: string, onEntry: (e: PerformanceEntry) => void) => {
    if (!supported.includes(type)) return;
    const o = new PerformanceObserver((list) => list.getEntries().forEach(onEntry));
    o.observe({ type, buffered: false });
    observers.push(o);
  };
  observe('longtask', (e) => {
    counters.longTasks.count++;
    counters.longTasks.totalMs += e.duration;
    counters.longTasks.maxMs = Math.max(counters.longTasks.maxMs, e.duration);
  });
  // A long animation frame that blocked input is a stall you could see.
  observe('long-animation-frame', (e) => {
    const blocking = (e as PerformanceEntry & { blockingDuration?: number }).blockingDuration ?? 0;
    if (blocking <= 0) return;
    counters.frames.stalls++;
    counters.frames.maxMs = Math.max(counters.frames.maxMs, e.duration);
  });
  bridge.ipcStats?.(true);
  let lastTimings = useEditorPool.getState().timings;

  const send = async () => {
    const pool = useEditorPool.getState().timings;
    const newOnes = newTimings(lastTimings, pool);
    lastTimings = pool;
    const memory = (
      performance as Performance & { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }
    ).memory;
    const processes = await bridge.appMetrics?.().catch(() => undefined);
    const report: WindowReport = {
      longTasks: {
        ...counters.longTasks,
        totalMs: r1(counters.longTasks.totalMs),
        maxMs: r1(counters.longTasks.maxMs),
      },
      frames: { stalls: counters.frames.stalls, maxMs: r1(counters.frames.maxMs) },
      dom: { nodes: document.getElementsByTagName('*').length },
      ...(memory ? { heap: { usedBytes: memory.usedJSHeapSize, totalBytes: memory.totalJSHeapSize } } : {}),
      listeners: listenerCount.count,
      switches: switchStats(newOnes),
      ipc: (bridge.ipcStats?.(true) ?? []).filter((r) => r.path !== 'diagnostics.report'),
      ...(processes?.length ? { processes: processes.slice(0, 20) } : {}),
    };
    counters = { longTasks: { count: 0, totalMs: 0, maxMs: 0 }, frames: { stalls: 0, maxMs: 0 } };
    const answer = await bridge.write<{ recording: boolean }>('diagnostics.report', report).catch(() => null);
    if (answer && !answer.recording) stop();
  };
  const timer = setInterval(() => void send(), Math.max(5000, intervalMs));
  const stop = () => {
    clearInterval(timer);
    for (const o of observers) o.disconnect();
    bridge.ipcStats?.(false);
    if (stopReporting === stop) stopReporting = null;
  };
  stopReporting = stop;
  return stop;
}

/** The timings in `next` that weren't in `before` (the pool appends and keeps the last 50). */
export function newTimings(before: readonly Timing[], next: readonly Timing[]): Timing[] {
  if (before === next) return [];
  const known = new Set(before);
  return next.filter((t) => !known.has(t));
}

/** Follows whether the engine records: reports while it does. Returns the cleanup. */
export function followDiagnostics(): () => void {
  const bridge = window.strukt;
  if (!bridge) return () => {};
  const check = () =>
    bridge
      .query<DiagnosticsStatus>('diagnostics.status')
      .then((st) => {
        if (st.recording) startReporting(st.intervalMs);
        else stopReporting?.();
      })
      .catch(() => {});
  void check();
  const off = bridge.onEngineEvent((e: BridgeEvent) => {
    if (e.type === 'diagnostics.started' || e.type === 'diagnostics.stopped') void check();
  });
  return () => {
    off();
    stopReporting?.();
  };
}
