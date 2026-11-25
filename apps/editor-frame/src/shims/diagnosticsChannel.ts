/**
 * A browser stand-in for Node's `diagnostics_channel`. The workbench's terminal ligatures addon
 * bundles a cache that imports it for metrics, and the browser build otherwise gets an empty
 * module, so `channel()` was undefined and the addon threw as it loaded. Nothing subscribes here:
 * every channel has no subscribers and publishing does nothing.
 */
const quiet = () => ({
  hasSubscribers: false,
  publish: (_message?: unknown) => {},
  subscribe: () => {},
  unsubscribe: () => false,
  bindStore: () => {},
  unbindStore: () => false,
  runStores: <T>(_data: unknown, fn: (...args: unknown[]) => T, thisArg?: unknown, ...args: unknown[]): T =>
    fn.apply(thisArg, args),
});

export const channel = (_name: string | symbol) => quiet();
export const hasSubscribers = (_name: string | symbol) => false;
export const subscribe = () => {};
export const unsubscribe = () => false;
export const tracingChannel = (_name: string) => ({
  start: quiet(),
  end: quiet(),
  asyncStart: quiet(),
  asyncEnd: quiet(),
  error: quiet(),
  hasSubscribers: false,
  subscribe: () => {},
  unsubscribe: () => false,
  traceSync: <T>(fn: (...args: unknown[]) => T, _ctx?: unknown, thisArg?: unknown, ...args: unknown[]): T =>
    fn.apply(thisArg, args),
  tracePromise: <T>(
    fn: (...args: unknown[]) => T,
    _ctx?: unknown,
    thisArg?: unknown,
    ...args: unknown[]
  ): T => fn.apply(thisArg, args),
  traceCallback: <T>(
    fn: (...args: unknown[]) => T,
    _pos?: number,
    _ctx?: unknown,
    thisArg?: unknown,
    ...args: unknown[]
  ): T => fn.apply(thisArg, args),
});

export default { channel, hasSubscribers, subscribe, unsubscribe, tracingChannel };
