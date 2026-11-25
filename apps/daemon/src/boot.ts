import { chmodSync, mkdirSync } from 'node:fs';
import {
  createLogger,
  loadConfig,
  struktHome,
  struktPaths,
  type Config,
  type Logger,
  type StruktPaths,
} from '@strukt/shared';

export interface BootOptions {
  /** Data folder. Defaults to $STRUKT_HOME or ~/Library/Application Support/strukt. */
  home?: string;
  /** Use this logger instead of the daemon log file (tests). */
  log?: Logger;
  /** Overrides applied on top of config.json (tests). */
  config?: (config: Config) => Config;
}

export interface BootContext {
  readonly paths: StruktPaths;
  readonly config: Config;
  readonly log: Logger;
}

/** Resolves the data folder, reads config.json and opens the daemon log. */
export function boot(options: BootOptions = {}): BootContext {
  const paths = struktPaths(options.home ?? struktHome());
  // The data folder holds the socket, token and database: only you can read it.
  mkdirSync(paths.home, { recursive: true, mode: 0o700 });
  chmodSync(paths.home, 0o700);
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
  const loaded = loadConfig(paths.config);
  const config = options.config ? options.config(loaded) : loaded;
  const log =
    options.log ?? createLogger({ name: 'daemon', level: config.daemon.logLevel, file: paths.daemonLog });
  return { paths, config, log };
}
