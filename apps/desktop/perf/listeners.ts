/**
 * Live event listeners of a page, by what they listen on and where they were added: a debug aid
 * for the soak (`pnpm soak --trace-listeners`) when the window's listener count grows. The
 * DevTools counter only says how many; this says which.
 *
 * `TRACK_LISTENERS` wraps `addEventListener` and `removeEventListener` before the page's code
 * runs (an init script), and keeps each live listener with its target (weakly, so a target the
 * page dropped is not kept alive) and the first stack frame outside this script.
 */

/** Installed in the page before its own code (`addInitScript`); safe to run twice. */
export const TRACK_LISTENERS = () => {
  const w = window as unknown as { __listeners?: unknown };
  if (w.__listeners) return;
  interface Entry {
    type: string;
    listener: unknown;
    capture: boolean;
    wrapped: unknown;
    at: string;
  }
  const byTarget = new WeakMap<EventTarget, Entry[]>();
  const targets = new Set<WeakRef<EventTarget>>();
  const refOf = new WeakMap<EventTarget, WeakRef<EventTarget>>();
  const proto = EventTarget.prototype;
  const add = proto.addEventListener;
  const remove = proto.removeEventListener;
  const where = () => {
    const lines = (new Error().stack ?? '').split('\n').slice(3);
    const frame = lines.find((l) => !l.includes('__listeners') && !l.includes('addEventListener')) ?? '';
    return frame.trim().replace(/^at /, '');
  };
  const captureOf = (options: unknown) =>
    typeof options === 'boolean' ? options : Boolean((options as { capture?: boolean } | undefined)?.capture);
  const drop = (target: EventTarget, entry: Entry) => {
    const list = byTarget.get(target);
    const i = list?.indexOf(entry) ?? -1;
    if (list && i >= 0) list.splice(i, 1);
  };
  proto.addEventListener = function (this: EventTarget, type: string, listener: unknown, options?: unknown) {
    if (!listener) return add.call(this, type, listener as EventListener, options as boolean);
    const target = this ?? window;
    const capture = captureOf(options);
    const list = byTarget.get(target) ?? [];
    if (list.some((e) => e.type === type && e.listener === listener && e.capture === capture)) return;
    const entry: Entry = { type, listener, capture, wrapped: listener, at: where() };
    const opts = options as { once?: boolean; signal?: AbortSignal } | undefined;
    if (typeof opts === 'object' && opts?.once) {
      entry.wrapped = function (this: unknown, event: Event) {
        drop(target, entry);
        return typeof listener === 'function'
          ? (listener as (e: Event) => unknown).call(this, event)
          : (listener as EventListenerObject).handleEvent(event);
      };
    }
    if (typeof opts === 'object' && opts?.signal) {
      if (opts.signal.aborted) return;
      add.call(opts.signal, 'abort', () => drop(target, entry), { once: true });
    }
    list.push(entry);
    byTarget.set(target, list);
    if (!refOf.has(target)) {
      const ref = new WeakRef(target);
      refOf.set(target, ref);
      targets.add(ref);
    }
    return add.call(target, type, entry.wrapped as EventListener, options as boolean);
  };
  proto.removeEventListener = function (
    this: EventTarget,
    type: string,
    listener: unknown,
    options?: unknown,
  ) {
    const target = this ?? window;
    const capture = captureOf(options);
    const list = byTarget.get(target);
    const entry = list?.find((e) => e.type === type && e.listener === listener && e.capture === capture);
    if (entry) drop(target, entry);
    return remove.call(target, type, (entry?.wrapped ?? listener) as EventListener, options as boolean);
  };
  const describe = (t: EventTarget) => {
    if (t === window) return 'window';
    if (t === document) return 'document';
    if (t instanceof Element) {
      const id = t.getAttribute('data-testid') ?? t.id;
      const cls = typeof t.className === 'string' ? t.className.split(/\s+/).filter(Boolean)[0] : '';
      const attached = t.isConnected ? '' : ' (detached)';
      return `${t.tagName.toLowerCase()}${id ? `#${id}` : cls ? `.${cls}` : ''}${attached}`;
    }
    return t.constructor?.name ?? 'object';
  };
  w.__listeners = {
    /** Live listeners grouped by `target type ← source`, most first. */
    count(): { total: number; by: Record<string, number> } {
      const by: Record<string, number> = {};
      let total = 0;
      for (const ref of targets) {
        const t = ref.deref();
        if (!t) {
          targets.delete(ref);
          continue;
        }
        const list = byTarget.get(t) ?? [];
        if (!list.length) continue;
        const name = describe(t);
        for (const e of list) {
          const key = `${name} ${e.type} ← ${e.at}`;
          by[key] = (by[key] ?? 0) + 1;
          total++;
        }
      }
      return { total, by };
    },
  };
};

export interface ListenerCount {
  total: number;
  by: Record<string, number>;
}

/** The keys whose count changed most between two counts, largest growth first. */
export function listenerGrowth(before: ListenerCount, after: ListenerCount, top = 15): [string, number][] {
  const keys = new Set([...Object.keys(before.by), ...Object.keys(after.by)]);
  return [...keys]
    .map((k): [string, number] => [k, (after.by[k] ?? 0) - (before.by[k] ?? 0)])
    .filter(([, d]) => d !== 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, top);
}
