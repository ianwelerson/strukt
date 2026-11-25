/**
 * Keeps a client (the app, the terminal dashboard) connected to the engine across restarts.
 *
 * Each daemon run has its own token, so when the engine stops and another one starts (Restart
 * the engine from another app, `strukt daemon stop` and a later command, an engine that failed),
 * the old connection can never work again. Without this the app stayed on it: every read failed,
 * no events came, and the engine, seeing no app, posted notifications through the helper while
 * the app was open. The link notices the event stream closing, checks whether the same engine
 * still answers, and moves to the one that runs, or waits for one with a backoff.
 */

export interface LinkConnection<C> {
  client: C;
  /** The daemon's process id: a new one means a new run with a new token. */
  pid: number;
  close(): Promise<void>;
}

export interface EngineLinkDeps<C> {
  /**
   * Connects. `start` is true only for the app's first connect, which may start the engine; a
   * reconnect only connects to one that runs. `onDisconnect` is called when its stream closes.
   */
  open(start: boolean, onDisconnect: () => void): Promise<LinkConnection<C> | null>;
  /** The pid of the engine that answers now, without keeping a connection; null when none. */
  probe(): Promise<number | null>;
  /** The app now talks to this client (first connect or after a reconnect). */
  connected(client: C): void;
  /** The client in use is gone; the app is looking for an engine again. */
  lost(): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

/** Backoff for finding an engine again: 0.5 s, doubling up to 10 s. */
export const reconnectDelayMs = (attempt: number): number => Math.min(500 * 2 ** attempt, 10_000);

export function createEngineLink<C>(deps: EngineLinkDeps<C>) {
  let current: LinkConnection<C> | undefined;
  /** Bumped by every connect and stop, so callbacks from an older connection do nothing. */
  let generation = 0;
  let wanted = false;
  let checking = false;
  let attempt = 0;
  let timer: unknown;

  const use = (conn: LinkConnection<C>) => {
    current = conn;
    attempt = 0;
    deps.connected(conn.client);
  };

  const connect = async (start: boolean): Promise<boolean> => {
    const g = ++generation;
    const conn = await deps.open(start, () => void check(g)).catch(() => null);
    if (!wanted || g !== generation) {
      await conn?.close().catch(() => {});
      return false;
    }
    if (!conn) {
      wait();
      return false;
    }
    use(conn);
    return true;
  };

  const wait = () => {
    if (!wanted || timer !== undefined) return;
    timer = deps.setTimer(() => {
      timer = undefined;
      void connect(false);
    }, reconnectDelayMs(attempt++));
  };

  /** The stream of connection `g` closed: still the same engine, or a new one, or none? */
  const check = async (g: number) => {
    if (!wanted || g !== generation || !current || checking) return;
    checking = true;
    try {
      const pid = await deps.probe().catch(() => null);
      // The same engine answers: its stream reconnects by itself.
      if (pid !== null && pid === current?.pid) return;
      if (!wanted || g !== generation) return;
      const old = current;
      current = undefined;
      deps.lost();
      await old?.close().catch(() => {});
      if (pid !== null) await connect(false);
      else wait();
    } finally {
      checking = false;
    }
  };

  return {
    /** Connects for the first time (starting the engine when the app owns one). */
    async start(): Promise<boolean> {
      wanted = true;
      if (current) return true;
      // Retry while a timed try waits: try now instead.
      if (timer !== undefined) deps.clearTimer(timer);
      timer = undefined;
      return connect(true);
    },
    /**
     * Something says the engine may be gone without the stream closing (a call refused, or a
     * token it no longer takes): check now, as when the stream closes.
     */
    suspect(): void {
      void check(generation);
    },
    /** Disconnects on purpose: no reconnect follows until `start` again. */
    async stop(): Promise<void> {
      wanted = false;
      generation++;
      if (timer !== undefined) deps.clearTimer(timer);
      timer = undefined;
      attempt = 0;
      const old = current;
      current = undefined;
      await old?.close().catch(() => {});
    },
    /** For tests: whether a retry is waiting. */
    waiting: () => timer !== undefined,
  };
}
export type EngineLink = ReturnType<typeof createEngineLink>;
