import type { Database } from '@strukt/db';
import type { Notification, ProviderRegistry } from '@strukt/providers';
import type { SettingsService } from './settings';

/**
 * Every notification Strukt sends goes through here, so `notifications.enabled` requirements them all.
 * While it is on, each one is recorded as a `notification.sent` event (the app shows it as a
 * macOS notification) and handed to every notifications provider that is set up. Off sends none.
 *
 * The event says whether an app was connected to show it (`appShows`). The macOS provider posts
 * only when none was, so an app that reads the event later (its event stream reconnected and
 * caught up) knows the engine already showed it and doesn't show it twice.
 */
export interface Notifier {
  /** Sends it when notifications are on. Resolves true when it went out. */
  send(notification: Notification & { blocking?: boolean }): Promise<boolean>;
}

export function createNotifier(deps: {
  database: Database;
  settings: SettingsService;
  providers: ProviderRegistry;
  /** The apps connected now that show notifications themselves (ADR 0018). */
  clients?: NotificationClients;
  onError?: (error: unknown, context: string) => void;
  /**
   * Focus (D36.17): true holds it for the digest at the end of focus instead of sending it now.
   * `blocking` marks an approval an agent waits on.
   */
  hold?: (notification: Notification & { blocking?: boolean }) => boolean;
}): Notifier {
  return {
    async send(notification) {
      if (!deps.settings.get()['notifications.enabled']) return false;
      if (deps.hold?.(notification)) return false;
      const n: Notification = {
        title: notification.title.slice(0, 200),
        ...(notification.body ? { body: notification.body.slice(0, 500) } : {}),
        ...(notification.route ? { route: notification.route } : {}),
      };
      const appShows = (deps.clients?.count() ?? 0) > 0;
      deps.database.events.append({ type: 'notification.sent', data: { ...n, appShows } });
      for (const provider of deps.providers.all('notifications'))
        await provider.notify(n).catch((e: unknown) => deps.onError?.(e, `notifying through ${provider.id}`));
      return true;
    },
  };
}

/** The words for a batch of new cards: one notification however many arrived together. */
export function inboxNotification(cards: number, spaceTitles: string[]): Notification {
  const where = spaceTitles.filter(Boolean);
  return {
    title: cards === 1 ? 'Something needs you' : `${cards} things need you`,
    ...(where.length ? { body: where.slice(0, 3).join(', ') + (where.length > 3 ? ', …' : '') } : {}),
    route: 'inbox',
  };
}

/**
 * Which clients show `notification.sent` events as notifications themselves: the app does while
 * it is connected. A notifications provider that posts on this Mac checks it, so the app and the
 * daemon never both notify (ADR 0018).
 */
export interface NotificationClients {
  /** Counts one client until the returned function is called. */
  add(): () => void;
  /** Clients connected now that show notifications. */
  count(): number;
}

export function createNotificationClients(): NotificationClients {
  let n = 0;
  return {
    add() {
      n++;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        n--;
      };
    },
    count: () => n,
  };
}
