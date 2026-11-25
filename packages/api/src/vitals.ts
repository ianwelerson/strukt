/**
 * The daemon process's own vitals for `health`: memory and what keeps its event loop busy
 * (timers, sockets, file requests), by kind. The soak (docs/performance.md) samples them to find
 * leaks; `strukt status --json` shows them.
 */
export interface ProcessVitals {
  /** Bytes. */
  rss: number;
  heapUsed: number;
  heapTotal: number;
  external: number;
  arrayBuffers: number;
  /** Live resources by kind, such as `Timeout`, `TCPWrap`, `PipeWrap` or `FSReqCallback`. */
  resources: Record<string, number>;
}

export function processVitals(): ProcessVitals {
  const { rss, heapUsed, heapTotal, external, arrayBuffers } = process.memoryUsage();
  const resources: Record<string, number> = {};
  for (const kind of process.getActiveResourcesInfo()) resources[kind] = (resources[kind] ?? 0) + 1;
  return { rss, heapUsed, heapTotal, external, arrayBuffers, resources };
}
