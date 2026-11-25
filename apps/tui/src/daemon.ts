/** The dashboard's one way to the daemon: any procedure by its path, typed by the catalog. */
import { connectionLost, createEngineLink, type Connection, type DaemonClient } from '@strukt/api/client';
import { entryOf } from './catalog';

export interface Daemon {
  call(path: string, input?: unknown): Promise<unknown>;
  /** Calls `onEvent` for each event the daemon records; returns the unsubscribe. */
  watch(onEvent: () => void): () => void;
  /**
   * Calls `fn` when the engine goes away (false) and when it is back (true). Only a daemon that
   * follows restarts has it.
   */
  onConnection?(fn: (connected: boolean) => void): () => void;
  close(): Promise<void>;
}

type Callable = {
  query(input?: unknown): Promise<unknown>;
  mutate(input?: unknown): Promise<unknown>;
  subscribe(
    input: unknown,
    handlers: {
      onStarted?(): void;
      onData(value: unknown): void;
      onError(error: unknown): void;
      onComplete?(): void;
    },
  ): { unsubscribe(): void };
};

const walk = (api: object, path: string) =>
  path
    .split('.')
    .reduce<Record<string, unknown>>(
      (node, key) => node[key] as Record<string, unknown>,
      api as Record<string, unknown>,
    ) as unknown as Callable;

function callOn(client: DaemonClient, path: string, input: unknown): Promise<unknown> {
  const entry = entryOf(path);
  const callable = walk(client.api, path);
  if (entry.kind === 'query') return callable.query(input);
  if (entry.kind === 'mutation') return callable.mutate(input);
  return Promise.reject(new Error(`${entry.title} streams events. Run: strukt ${entry.cli}`));
}

/**
 * Subscribes to every event. Reloads once the subscription is live too: an event recorded
 * between the first load and the subscription starting would otherwise be missed.
 */
function subscribe(client: DaemonClient, onEvent: () => void, onEnd: () => void) {
  return walk(client.api, 'events.subscribe').subscribe(
    {},
    { onStarted: () => onEvent(), onData: onEvent, onError: onEnd, onComplete: onEnd },
  );
}

/** A daemon over one client, for tests and one-off use. */
export function daemonFrom(client: DaemonClient): Daemon {
  return {
    call: (path, input) => callOn(client, path, input),
    watch(onEvent) {
      const sub = subscribe(client, onEvent, () => {});
      return () => sub.unsubscribe();
    },
    close: () => client.close(),
  };
}

export interface FollowOptions {
  /** Connects; `start` only for the first connect, which may start the engine. */
  open(start: boolean, onDisconnect: () => void): Promise<Connection | null>;
  /** The pid of the engine that answers now, or null. */
  probe(): Promise<number | null>;
}

/**
 * A daemon that follows engine restarts, as the app does: when the event stream ends or a call
 * finds the engine gone, it looks for the engine that runs now, moves to it and subscribes again
 * (the shared engine link). Resolves once the first connect worked; rejects with why it didn't.
 */
export async function followDaemon(options: FollowOptions): Promise<Daemon> {
  let client: DaemonClient | undefined;
  let firstError: unknown;
  const watchers = new Set<{ onEvent: () => void; sub?: { unsubscribe(): void } }>();
  const connection = new Set<(connected: boolean) => void>();
  const link = createEngineLink<DaemonClient>({
    async open(start, onDisconnect) {
      try {
        const conn = await options.open(start, onDisconnect);
        return conn && { client: conn.client, pid: conn.info.pid, close: () => conn.client.close() };
      } catch (error) {
        firstError ??= error;
        return null;
      }
    },
    probe: options.probe,
    connected(c) {
      client = c;
      for (const w of watchers) w.sub = subscribe(c, w.onEvent, () => link.suspect());
      for (const fn of connection) fn(true);
      // What changed while it was away: reload once.
      for (const w of watchers) w.onEvent();
    },
    lost() {
      client = undefined;
      for (const w of watchers) w.sub?.unsubscribe();
      for (const fn of connection) fn(false);
    },
    setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
    clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
  });
  if (!(await link.start())) {
    await link.stop();
    throw firstError instanceof Error ? firstError : new Error('The engine did not answer.');
  }
  return {
    async call(path, input) {
      if (!client) throw new Error('The engine is not connected. Strukt reconnects by itself.');
      try {
        return await callOn(client, path, input);
      } catch (error) {
        if (connectionLost(error)) link.suspect();
        throw error;
      }
    },
    watch(onEvent) {
      const w: { onEvent: () => void; sub?: { unsubscribe(): void } } = { onEvent };
      watchers.add(w);
      if (client) w.sub = subscribe(client, onEvent, () => link.suspect());
      return () => {
        w.sub?.unsubscribe();
        watchers.delete(w);
      };
    },
    onConnection(fn) {
      connection.add(fn);
      return () => void connection.delete(fn);
    },
    close: () => link.stop(),
  };
}
