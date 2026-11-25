/**
 * The app binary started by the daemon to show one notification while Strukt is closed
 * (ADR 0018, ADR 0023). It opens no window and no engine connection, posts the notification as
 * Strukt's with its route in the identifier, and ends as soon as macOS has it. A click, on the
 * banner or later in Notification Center, then goes to the app itself: macOS starts Strukt with
 * the click as its launch info, or hands it to the running app (notificationClicks.ts).
 */
import { decodeNotifyArg, NOTIFY_FLAG, notificationId, type NotifyRequest } from '@strukt/shared';

/** How long the helper waits for macOS to take the notification before it gives up. */
export const NOTIFY_POST_TIMEOUT_MS = 10_000;

/**
 * `undefined`: a normal start. `null`: started to notify with an argument that doesn't read, so
 * it quits without showing anything. Otherwise the notification to show.
 */
export function notifyRequestFrom(argv: readonly string[]): NotifyRequest | null | undefined {
  if (!argv.some((a) => a.startsWith(NOTIFY_FLAG))) return undefined;
  return decodeNotifyArg(argv) ?? null;
}

export interface NotifyHelperDeps {
  /**
   * Posts the notification under this identifier. Calls `onPosted` once macOS has it and
   * `onFailed` when it can't be shown (notifications off for Strukt, for one). False when this
   * Mac can't show notifications at all.
   */
  post(n: NotifyRequest, id: string, events: { onPosted(): void; onFailed(): void }): boolean;
  /**
   * Ends the helper once its notification is posted, without the app's normal shutdown: a
   * normal quit takes back the notifications this process posted, which would empty Notification
   * Center of it.
   */
  leave(): void;
  /** Quits normally, when nothing was posted. */
  quit(): void;
  setTimer(fn: () => void, ms: number): void;
}

export function runNotifyHelper(
  request: NotifyRequest | null,
  deps: NotifyHelperDeps,
  timeoutMs = NOTIFY_POST_TIMEOUT_MS,
): void {
  let done = false;
  const finish = (posted: boolean) => {
    if (done) return;
    done = true;
    if (posted) deps.leave();
    else deps.quit();
  };
  if (!request) return finish(false);
  const shown = deps.post(request, notificationId(request.route), {
    onPosted: () => finish(true),
    onFailed: () => finish(false),
  });
  if (!shown) return finish(false);
  deps.setTimer(() => finish(false), timeoutMs);
}
