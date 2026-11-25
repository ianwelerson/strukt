/** How long cursor, language and problem updates wait, so typing and tab switches stay quiet. */
export const STATE_QUIET_MS = 120;

export interface Scheduler {
  /** Runs `f` before the next paint (`requestAnimationFrame`). */
  frame(f: () => void): void;
  later(f: () => void, ms: number): unknown;
  cancel(timer: unknown): void;
}

/**
 * Decides when the frame tells the app about its editor. A new side view goes at once (the
 * activity bar highlights it); cursor, language and problems (the status bar) go once things
 * have been quiet for `quietMs`; a message that says the same as the last one never goes.
 * Each message renders part of the app's shell, and the shell composites this frame, so
 * fewer of them keep tab switches and typing smooth.
 */
export function stateReporter<M extends { view: string | null }>(
  read: () => M,
  post: (message: M) => void,
  schedule: Scheduler,
  quietMs: number = STATE_QUIET_MS,
): () => void {
  let last: string | undefined;
  let lastView: string | null | undefined;
  let queued = false;
  let timer: unknown;
  const flush = () => {
    timer = undefined;
    const message = read();
    lastView = message.view;
    const key = JSON.stringify(message);
    if (key === last) return;
    last = key;
    post(message);
  };
  return () => {
    if (queued) return;
    queued = true;
    schedule.frame(() => {
      queued = false;
      if (timer !== undefined) schedule.cancel(timer);
      if (read().view !== lastView) flush();
      else timer = schedule.later(flush, quietMs);
    });
  };
}
