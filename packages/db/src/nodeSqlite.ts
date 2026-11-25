/**
 * better-sqlite3's API on `node:sqlite` (build plan D35.4). Where a native addon can't load (a
 * plugin host that refuses addons signed by others), the core's database opens on the SQLite
 * built into Node instead, with the same Drizzle driver, schema and migrations. Only what Drizzle
 * and Strukt use is here: prepare (run, get, all, raw), exec, pragma, transaction and close.
 */
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import type Sqlite from 'better-sqlite3';

type Params = unknown[];

/** better-sqlite3 binds true and false as 1 and 0; node:sqlite refuses booleans. */
const bind = (params: Params): SQLInputValue[] =>
  params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : (p as SQLInputValue)));

class Statement {
  constructor(
    private readonly stmt: StatementSync,
    private readonly arrays = false,
  ) {}

  private named(params: Params): [Record<string, SQLInputValue>, ...SQLInputValue[]] | null {
    const [first] = params;
    if (
      params.length === 1 &&
      first &&
      typeof first === 'object' &&
      !Array.isArray(first) &&
      !ArrayBuffer.isView(first)
    )
      return [
        Object.fromEntries(
          Object.entries(first as Record<string, unknown>).map(([k, v]) => [k, bind([v])[0]!]),
        ),
      ];
    return null;
  }
  private call<T>(fn: 'run' | 'get' | 'all', params: Params): T {
    this.stmt.setReturnArrays(this.arrays);
    const named = this.named(params);
    return (named ? this.stmt[fn](...named) : this.stmt[fn](...bind(params))) as T;
  }

  run(...params: Params): Sqlite.RunResult {
    const r = this.call<{ changes: number | bigint; lastInsertRowid: number | bigint }>('run', params);
    return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
  }
  get(...params: Params): unknown {
    return this.call('get', params);
  }
  all(...params: Params): unknown[] {
    return this.call('all', params);
  }
  /** Rows as arrays, as Drizzle reads them. */
  raw(on = true): Statement {
    return new Statement(this.stmt, on);
  }
}

type TransactionFn = ((...args: unknown[]) => unknown) & {
  deferred: (...args: unknown[]) => unknown;
  immediate: (...args: unknown[]) => unknown;
  exclusive: (...args: unknown[]) => unknown;
};

/** A database on `node:sqlite` that Drizzle's better-sqlite3 driver and Strukt's code accept. */
export class NodeSqliteDatabase {
  readonly name: string;
  private readonly db: DatabaseSync;
  private depth = 0;

  constructor(file: string) {
    this.name = file;
    this.db = new DatabaseSync(file);
  }

  get open(): boolean {
    return this.db.isOpen;
  }
  get inTransaction(): boolean {
    return this.depth > 0;
  }

  prepare(sql: string): Statement {
    return new Statement(this.db.prepare(sql));
  }

  exec(sql: string): this {
    this.db.exec(sql);
    return this;
  }

  /** `pragma('journal_mode = WAL')`, or with `{ simple: true }` the first value of the answer. */
  pragma(source: string, options?: { simple?: boolean }): unknown {
    const rows = this.db.prepare(`PRAGMA ${source}`).all() as Record<string, unknown>[];
    if (options?.simple) {
      const first = rows[0];
      return first ? Object.values(first)[0] : undefined;
    }
    return rows;
  }

  /** better-sqlite3's transaction: BEGIN at the top, a savepoint when nested. */
  transaction(fn: (...args: unknown[]) => unknown): TransactionFn {
    const runAs =
      (begin: string) =>
      (...args: unknown[]) => {
        const nested = this.depth > 0;
        const savepoint = `strukt_sp${this.depth}`;
        this.db.exec(nested ? `SAVEPOINT ${savepoint}` : begin);
        this.depth++;
        try {
          const result = fn(...args);
          this.depth--;
          this.db.exec(nested ? `RELEASE ${savepoint}` : 'COMMIT');
          return result;
        } catch (error) {
          this.depth--;
          this.db.exec(nested ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');
          throw error;
        }
      };
    const tx = runAs('BEGIN') as TransactionFn;
    tx.deferred = runAs('BEGIN DEFERRED');
    tx.immediate = runAs('BEGIN IMMEDIATE');
    tx.exclusive = runAs('BEGIN EXCLUSIVE');
    return tx;
  }

  close(): this {
    if (this.db.isOpen) this.db.close();
    return this;
  }
}
