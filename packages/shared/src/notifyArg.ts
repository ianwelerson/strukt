/**
 * The one argument a packaged daemon starts the app binary with to show a notification while
 * the app is closed (ADR 0018): `--strukt-notify=<base64url JSON>`. Only a title, a text and a
 * route pass, each cut to the notifier's limits; anything else in it is ignored.
 */
export const NOTIFY_FLAG = '--strukt-notify=';

export interface NotifyRequest {
  title: string;
  body?: string;
  route?: string;
}

export function encodeNotifyArg(n: NotifyRequest): string {
  const data: NotifyRequest = {
    title: n.title.slice(0, 200),
    ...(n.body ? { body: n.body.slice(0, 500) } : {}),
    ...(n.route ? { route: n.route.slice(0, 200) } : {}),
  };
  return NOTIFY_FLAG + Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
}

/** The notification an app was started to show, or undefined for a normal start. */
export function decodeNotifyArg(argv: readonly string[]): NotifyRequest | undefined {
  const arg = argv.find((a) => a.startsWith(NOTIFY_FLAG));
  if (!arg) return undefined;
  try {
    const raw = JSON.parse(
      Buffer.from(arg.slice(NOTIFY_FLAG.length), 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    const title = typeof raw.title === 'string' ? raw.title.slice(0, 200).trim() : '';
    if (!title) return undefined;
    return {
      title,
      ...(typeof raw.body === 'string' && raw.body ? { body: raw.body.slice(0, 500) } : {}),
      ...(typeof raw.route === 'string' && raw.route ? { route: raw.route.slice(0, 200) } : {}),
    };
  } catch {
    return undefined;
  }
}

const ROUTE = /^[a-z][a-z-]{0,31}(\/[A-Za-z0-9_-]{1,100})?$/;

/**
 * A route is an app route such as `inbox`, `activity` or `space/spc_1`: the route when it has
 * that shape, else undefined.
 */
export const safeRoute = (route: unknown): string | undefined =>
  typeof route === 'string' && ROUTE.test(route) ? route : undefined;

/**
 * Every Strukt notification carries its route in its identifier (ADR 0023), so a click reaches
 * the right screen from any process: the helper that posted it may be gone, and the app may be
 * starting because of the click. `strukt:<route>#<unique>`, with an empty route when it has none.
 */
const ID_PREFIX = 'strukt:';
const ID = /^strukt:([^#]*)#[A-Za-z0-9-]{1,64}$/;

export const notificationId = (route: string | undefined, unique: string = crypto.randomUUID()): string =>
  `${ID_PREFIX}${safeRoute(route) ?? ''}#${unique}`;

/** The route a notification's identifier carries, or undefined (none, or not one of Strukt's). */
export function routeFromNotificationId(id: unknown): string | undefined {
  if (typeof id !== 'string') return undefined;
  const m = ID.exec(id);
  return m ? safeRoute(m[1]) : undefined;
}

/**
 * The route of the notification whose click started the app: macOS hands the app the click as
 * its launch info (`identifier` is the notification's). Undefined for any other start.
 */
export const routeFromLaunchInfo = (info: unknown): string | undefined =>
  info && typeof info === 'object'
    ? routeFromNotificationId((info as { identifier?: unknown }).identifier)
    : undefined;
