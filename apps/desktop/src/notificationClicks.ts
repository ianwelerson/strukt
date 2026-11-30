/**
 * Clicks on Strukt's notifications, wherever they were posted (ADR 0023).
 *
 * Each notification carries its route in its identifier. A click reaches the app in one of
 * three ways, and each one opens the notification's screen:
 * - one this app posted: its own `click` event, as long as the app holds on to it;
 * - one posted by an earlier run of the app or by the daemon's helper, while the app runs: the
 *   app picks those up from Notification Center (`adopt`) when it starts and each time it
 *   connects to the engine again, since the helper posts only while no app is connected;
 * - any, while Strukt is not running: macOS starts the app with the click as its launch info
 *   (`routeFromLaunchInfo`).
 */
import { notificationId, routeFromNotificationId } from '@strukt/shared';

/** The part of Electron's `Notification` this needs. */
export interface ClickableNote {
  readonly id: string;
  on(event: 'click' | 'close', listener: () => void): unknown;
  /** A button on it (macOS), by its index in `actions`. */
  on(event: 'action', listener: (event: unknown, index: number) => void): unknown;
  show(): void;
}

export interface NotificationClicksDeps {
  /** A new notification with this identifier (not shown yet). */
  create(options: { id: string; title: string; body: string; actions?: string[] }): ClickableNote;
  /** The app's notifications still in Notification Center, each live for clicks. */
  delivered(): Promise<ClickableNote[]>;
  /** Opens the app on a notification's screen, or where it was when the route doesn't read. */
  open(route: string | undefined): void;
}

/**
 * How many notifications the app keeps a hold of. Notification Center keeps fewer than this
 * per app, and Electron takes a notification back once nothing holds it.
 */
export const HELD_NOTES = 100;

export function createNotificationClicks(deps: NotificationClicksDeps, limit = HELD_NOTES) {
  const held = new Map<string, ClickableNote>();
  let adopting: Promise<number> | undefined;

  const hold = (note: ClickableNote) => {
    if (held.has(note.id)) return false;
    held.set(note.id, note);
    note.on('click', () => {
      held.delete(note.id);
      deps.open(routeFromNotificationId(note.id));
    });
    note.on('close', () => held.delete(note.id));
    // The oldest goes first; Notification Center has long let go of it.
    while (held.size > limit) held.delete(held.keys().next().value as string);
    return true;
  };

  return {
    /** Shows one notification; a click opens its route. */
    show(n: {
      title: string;
      body?: string;
      route?: string;
      /** Buttons, and what each does when pressed (a meeting's Join and Prep). */
      actions?: { label: string; run: () => void }[];
    }) {
      const note = deps.create({
        id: notificationId(n.route),
        title: n.title,
        body: n.body ?? '',
        ...(n.actions?.length ? { actions: n.actions.map((a) => a.label) } : {}),
      });
      hold(note);
      if (n.actions?.length)
        note.on('action', (_e: unknown, index: number) => {
          held.delete(note.id);
          n.actions![index]?.run();
        });
      note.show();
      return note.id;
    },
    /**
     * Picks up the notifications in Notification Center this app doesn't hold yet. A call made
     * while one runs reads again after it. Resolves with how many it picked up.
     */
    adopt(): Promise<number> {
      const run = (adopting ?? Promise.resolve(0)).then(() =>
        deps
          .delivered()
          .then((notes) => notes.filter((n) => hold(n)).length)
          .catch(() => 0),
      );
      adopting = run;
      return run;
    },
    /** How many it holds (for tests). */
    held: () => held.size,
  };
}
