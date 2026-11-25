import Sqlite from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventStore } from './events';
import { NodeSqliteDatabase } from './nodeSqlite';
import * as schema from './schema';
import { createSearch, type Search } from './search';

export type Schema = typeof schema;
export type StruktDb = BetterSQLite3Database<Schema>;

// A string, not `new URL(…)`: under jsdom (UI tests) the global URL isn't Node's.
export const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '../migrations');

export interface Database {
  /** Typed Drizzle query builder. */
  readonly db: StruktDb;
  /** The raw connection, for pragmas and diagnostics. */
  readonly sqlite: Sqlite.Database;
  readonly events: EventStore;
  readonly search: Search;
  /**
   * Runs `fn` in one transaction. Events appended inside reach subscribers only after it commits,
   * and not at all if it throws.
   */
  transaction<T>(fn: (db: StruktDb) => T): T;
  close(): void;
}

export interface OpenOptions {
  /** Database file, or ':memory:' (tests). */
  file: string;
  /** Run pending migrations on open (default true). */
  migrate?: boolean;
  /**
   * `better-sqlite3` (the default) or `node`, the SQLite built into Node, for hosts that can't
   * load a native addon. Same schema, migrations and behavior.
   */
  driver?: 'better-sqlite3' | 'node';
}

/** Opens (and creates) the database in WAL mode and brings its schema up to date. */
export function openDatabase(options: OpenOptions): Database {
  if (options.file !== ':memory:') mkdirSync(dirname(options.file), { recursive: true });
  // STRUKT_DB_DRIVER=node runs a test suite on node:sqlite, to check both drivers behave the same.
  const driver = options.driver ?? (process.env.STRUKT_DB_DRIVER === 'node' ? 'node' : 'better-sqlite3');
  const sqlite =
    driver === 'node'
      ? (new NodeSqliteDatabase(options.file) as unknown as Sqlite.Database)
      : new Sqlite(options.file);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  const db = drizzle({ client: sqlite, schema });
  if (options.migrate !== false) migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const events = new EventStore(db);
  const search = createSearch(sqlite);

  return {
    db,
    sqlite,
    events,
    search,
    transaction<T>(fn: (tx: StruktDb) => T): T {
      return events.buffered(() => sqlite.transaction(() => fn(db))());
    },
    close() {
      events.clear();
      if (sqlite.open) sqlite.close();
    },
  };
}
