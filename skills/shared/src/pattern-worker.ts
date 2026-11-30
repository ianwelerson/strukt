/**
 * `text-pattern` reads in a browser page. Node runs a pattern in a `vm` context with a time cap;
 * a page has no `vm`, so it runs the same script in a Web Worker made from a blob URL and stops
 * the worker when the cap runs out. The matches go through the core's `patternRows`, and the
 * words for a stopped or broken pattern are the core's, so a page reads a result exactly as the
 * Mac app and Orca do.
 */
import {
  MAX_SOURCE_ROWS,
  MAX_TEXT_CHARS,
  PATTERN_FAILED_TEXT,
  PATTERN_SOURCE,
  PATTERN_TIMEOUT_MS,
  PATTERN_TIMEOUT_TEXT,
  patternRows,
  type ReadOutcome,
} from '@strukt/core/dashboards/read';

/** What a worker needs from the page: `Worker`, `Blob` and `URL`, so tests can pass fakes. */
export interface WorkerHost {
  createWorker(source: string): {
    postMessage(message: unknown): void;
    terminate(): void;
    onmessage: ((event: { data: unknown }) => void) | null;
    onerror: ((event: unknown) => void) | null;
  };
}

/** The worker's script: one message in (text, pattern, max), the matches out. */
export const WORKER_SOURCE = `
self.onmessage = (event) => {
  const { text, pattern, max } = event.data;
  let out = [];
  let more = false;
  try {
    ${PATTERN_SOURCE}
    self.postMessage({ ok: true, out, more });
  } catch (error) {
    self.postMessage({ ok: false });
  }
};
`;

/** The browser's own workers, from a blob URL (a page can't load a worker file from elsewhere). */
export const browserWorkers: WorkerHost = {
  createWorker(source) {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    return worker as unknown as ReturnType<WorkerHost['createWorker']>;
  },
};

/**
 * Runs a pattern over a result's text in a fresh worker, stopped after `timeoutMs`. Resolves the
 * same outcome `matchPattern` gives in Node; never rejects.
 */
export function runPatternInWorker(
  text: string,
  pattern: string,
  { host = browserWorkers, timeoutMs = PATTERN_TIMEOUT_MS }: { host?: WorkerHost; timeoutMs?: number } = {},
): Promise<ReadOutcome> {
  return new Promise((resolve) => {
    let worker: ReturnType<WorkerHost['createWorker']>;
    try {
      worker = host.createWorker(WORKER_SOURCE);
    } catch {
      resolve({ ok: false, error: PATTERN_FAILED_TEXT });
      return;
    }
    let done = false;
    const finish = (outcome: ReadOutcome) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      worker.terminate();
      resolve(outcome);
    };
    const timer = setTimeout(() => finish({ ok: false, error: PATTERN_TIMEOUT_TEXT }), timeoutMs);
    worker.onmessage = (event) => {
      const data = event.data as { ok: boolean; out?: unknown; more?: unknown };
      finish(data.ok ? patternRows(data.out, data.more) : { ok: false, error: PATTERN_FAILED_TEXT });
    };
    worker.onerror = () => finish({ ok: false, error: PATTERN_FAILED_TEXT });
    worker.postMessage({ text: text.slice(0, MAX_TEXT_CHARS), pattern, max: MAX_SOURCE_ROWS });
  });
}
