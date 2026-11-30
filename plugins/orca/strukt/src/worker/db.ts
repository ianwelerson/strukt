// The engine's state, in SQLite through Node's built-in node:sqlite (Orca's worker refuses
// better-sqlite3, a native addon signed by someone else). Every restart reads it back.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface QueueItemRow {
  id: string;
  title: string;
  project_id: string;
  instructions: string;
  ord: number;
  estimate: number | null;
  /** 1 when you paused it: the queue skips it until you resume it. */
  held?: number;
  estimate_by?: string;
  depends_on: string;
  start_option: 'start' | 'set_up_and_wait';
  agent: string;
  run_mode: 'normal' | 'fast';
  workflow_id: string;
  status: 'todo' | 'queued' | 'started' | 'removed';
  workspace_id: string | null;
  created_at: number;
  /** A tracker item's origin; null for a brief. */
  source?: 'github' | 'linear' | null;
  source_key?: string | null;
  source_url?: string | null;
  /** Starts no sooner than this (epoch ms): an approved day plan set it (Today). */
  not_before?: number | null;
}

export interface SpaceRow {
  workspace_id: string;
  title: string;
  project_id: string | null;
  path: string;
  branch: string | null;
  base: string | null;
  queue_item_id: string | null;
  workflow_id: string;
  run_mode: 'normal' | 'fast';
  data: string;
  priority: number;
  created_at: number;
}

export function openDb(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS queue_items (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT NOT NULL,
      instructions TEXT NOT NULL DEFAULT '', ord INTEGER NOT NULL, estimate INTEGER,
      depends_on TEXT NOT NULL DEFAULT '[]', start_option TEXT NOT NULL DEFAULT 'start',
      agent TEXT NOT NULL DEFAULT 'claude', run_mode TEXT NOT NULL DEFAULT 'normal',
      workflow_id TEXT NOT NULL DEFAULT 'ship-draft-pr', status TEXT NOT NULL DEFAULT 'queued',
      workspace_id TEXT, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS spaces (
      workspace_id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT, path TEXT NOT NULL,
      branch TEXT, base TEXT, queue_item_id TEXT, workflow_id TEXT NOT NULL DEFAULT 'free-form',
      run_mode TEXT NOT NULL DEFAULT 'normal', data TEXT NOT NULL DEFAULT '{}',
      priority INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL,
      subject TEXT, data TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // Added after the first version: a queued item you paused is skipped until you resume it.
  try {
    db.exec('ALTER TABLE queue_items ADD COLUMN held INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Already there.
  }
  try {
    // 'auto' when the size is the guess from the brief, 'you' when you picked it.
    db.exec("ALTER TABLE queue_items ADD COLUMN estimate_by TEXT NOT NULL DEFAULT 'auto'");
  } catch {
    // Already there.
  }
  try {
    // Where a queued item came from: a tracker (github, linear) with its key and link, or a brief (null).
    db.exec('ALTER TABLE queue_items ADD COLUMN source TEXT');
    db.exec('ALTER TABLE queue_items ADD COLUMN source_key TEXT');
    db.exec('ALTER TABLE queue_items ADD COLUMN source_url TEXT');
  } catch {
    // Already there.
  }
  try {
    // Today: an approved plan's start time for a queued item.
    db.exec('ALTER TABLE queue_items ADD COLUMN not_before INTEGER');
  } catch {
    // Already there.
  }
  return db;
}

export function event(db: DatabaseSync, type: string, subject: string | null, data: unknown = {}): void {
  db.prepare('INSERT INTO events (at, type, subject, data) VALUES (?, ?, ?, ?)').run(
    Date.now(),
    type,
    subject,
    JSON.stringify(data),
  );
}

export function kvGet<T>(db: DatabaseSync, key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : fallback;
}

export function kvSet(db: DatabaseSync, key: string, value: unknown): void {
  db.prepare(
    'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, JSON.stringify(value));
}
