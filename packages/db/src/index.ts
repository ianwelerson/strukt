/** @strukt/db: SQLite storage: Drizzle schema, migrations and the append-only event store. */
export const PACKAGE = '@strukt/db' as const;
export * from './schema';
export {
  openDatabase,
  MIGRATIONS_FOLDER,
  type Database,
  type OpenOptions,
  type StruktDb,
  type Schema,
} from './database';
export { NodeSqliteDatabase } from './nodeSqlite';
export { EventStore, type NewEvent, type EventQuery, type EventListener } from './events';
export {
  toMatchQuery,
  SEARCH_KINDS,
  type Search,
  type SearchHit,
  type SearchKind,
  type TranscriptHit,
  type TranscriptSearchOptions,
} from './search';
/** Query helpers, re-exported so higher layers share this package's Drizzle instance. */
export {
  and,
  or,
  not,
  eq,
  ne,
  gt,
  gte,
  lt,
  lte,
  inArray,
  notInArray,
  isNull,
  isNotNull,
  asc,
  desc,
  sql,
  count,
  max,
} from 'drizzle-orm';
