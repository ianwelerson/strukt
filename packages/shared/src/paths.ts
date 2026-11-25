import { homedir } from 'node:os';
import { join } from 'node:path';

/** Unix socket paths longer than this fail to bind on macOS (sun_path is 104 bytes). */
export const MAX_SOCKET_PATH = 103;

/** Every file the daemon and its clients agree on, rooted at one folder. */
export interface StruktPaths {
  /** The data folder: ~/Library/Application Support/strukt, or $STRUKT_HOME. */
  readonly home: string;
  /** User config (daemon boot options), JSON. */
  readonly config: string;
  /** SQLite database. */
  readonly db: string;
  /** The daemon's Unix socket (mode 0600). */
  readonly socket: string;
  /** Held while a daemon runs; contains its pid. */
  readonly lock: string;
  /** Written by a running daemon (mode 0600): pid, socket and the per-start token. */
  readonly runtime: string;
  /** Log files. */
  readonly logs: string;
  readonly daemonLog: string;
  /** Local diagnostics (ADR 0033): the recorder's samples and the findings file. */
  readonly diagnostics: string;
  /**
   * Claude Code's state folder for each other Claude account (D22.3), one folder per account:
   * its `CLAUDE_CONFIG_DIR`. Inside the data folder, so the sandbox keeps every other account's
   * folder out of a session's reach.
   */
  readonly claudeAccounts: string;
}

/** The data folder. `STRUKT_HOME` overrides it (tests, dev preview copies). */
export function struktHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.STRUKT_HOME?.trim();
  if (override) return override;
  return defaultStruktHome();
}

/** The data folder when `STRUKT_HOME` isn't set: ~/Library/Application Support/strukt. */
export function defaultStruktHome(): string {
  return join(homedir(), 'Library', 'Application Support', 'strukt');
}

export function struktPaths(home: string = struktHome()): StruktPaths {
  const logs = join(home, 'logs');
  return {
    home,
    config: join(home, 'config.json'),
    db: join(home, 'strukt.db'),
    socket: join(home, 'daemon.sock'),
    lock: join(home, 'daemon.lock'),
    runtime: join(home, 'daemon.json'),
    logs,
    daemonLog: join(logs, 'daemon.log'),
    diagnostics: join(home, 'diagnostics'),
    claudeAccounts: join(home, 'agents', 'claude'),
  };
}
