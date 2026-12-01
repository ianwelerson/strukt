/**
 * VS Code ends a call it gave up on, such as one still out when the connection to the editor
 * server closes at quit, with its cancellation error: name and message both "Canceled". The
 * workbench never reports those as errors, and the frame follows the same rule for promises
 * nobody waited on.
 */
export function isCancellation(reason: unknown): boolean {
  if (!reason || typeof reason !== 'object') return false;
  const { name, message } = reason as { name?: unknown; message?: unknown };
  return name === 'Canceled' && message === 'Canceled';
}

/** Keeps the workbench's cancelled calls out of the frame's error reports. */
export function ignoreCancellations(target: Pick<Window, 'addEventListener'>): void {
  target.addEventListener('unhandledrejection', (e) => {
    if (isCancellation(e.reason)) e.preventDefault();
  });
}
