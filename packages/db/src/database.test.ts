import { is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  chapters,
  eq,
  openDatabase,
  transcript,
  projects,
  queueItems,
  repos,
  spaces,
  toMatchQuery,
  type Database,
  type EventRow,
} from './index';
import * as schema from './schema';

const open: Database[] = [];
const dirs: string[] = [];
function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-db-'));
  dirs.push(dir);
  return join(dir, 'strukt.db');
}
function openAt(file: string): Database {
  const db = openDatabase({ file });
  open.push(db);
  return db;
}
afterEach(() => {
  for (const db of open.splice(0)) db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function seed(db: Database) {
  db.db.insert(repos).values({ id: 'r1', path: '/code/web' }).run();
  db.db.insert(projects).values({ id: 'p1', repoId: 'r1', name: 'web' }).run();
}

describe('openDatabase', () => {
  it('uses WAL with foreign keys on', () => {
    const db = openAt(tempFile());
    expect(db.sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('creates every table and column in the schema', () => {
    const db = openAt(':memory:');
    const tables = (Object.values(schema) as unknown[]).filter(
      (v): v is SQLiteTable => typeof v === 'object' && v !== null && is(v, SQLiteTable),
    );
    expect(tables.length).toBe(51);
    for (const table of tables) {
      const config = getTableConfig(table);
      const columns = (
        db.sqlite.prepare(`PRAGMA table_info(${config.name})`).all() as { name: string }[]
      ).map((c) => c.name);
      expect(columns.sort(), config.name).toEqual(config.columns.map((c) => c.name).sort());
    }
  });

  it('applies migrations once and keeps data across reopen', () => {
    const file = tempFile();
    const first = openAt(file);
    seed(first);
    first.events.append({ type: 'test.written', data: { n: 1 } });
    first.close();
    const second = openAt(file);
    expect(
      second.db
        .select()
        .from(projects)
        .all()
        .map((p) => p.name),
    ).toEqual(['web']);
    expect(second.events.list().map((e) => e.type)).toEqual(['test.written']);
  });

  it('fills defaults for JSON and enum columns', () => {
    const db = openAt(':memory:');
    seed(db);
    const p = db.db.select().from(projects).where(eq(projects.id, 'p1')).get()!;
    expect(p.trackers).toEqual([]);
    expect(p.appPath).toBe('.');
    const r = db.db.select().from(repos).where(eq(repos.id, 'r1')).get()!;
    expect(r.kind).toBe('single');
    expect(p.createdAt).toBeGreaterThan(1_700_000_000_000);
  });

  it('enforces foreign keys', () => {
    const db = openAt(':memory:');
    expect(() => db.db.insert(projects).values({ id: 'p', repoId: 'missing', name: 'x' }).run()).toThrow(
      /FOREIGN KEY/,
    );
  });
});

describe('event store', () => {
  it('appends with increasing sequence numbers and filters', () => {
    const db = openAt(':memory:');
    const a = db.events.append({ type: 'space.created', subjectType: 'space', subjectId: 's1' });
    const b = db.events.append({
      type: 'space.paused',
      subjectType: 'space',
      subjectId: 's1',
      data: { why: 'x' },
    });
    db.events.append({ type: 'queue.brief_added', subjectType: 'queue_item', subjectId: 'q1' });
    expect(b.seq).toBeGreaterThan(a.seq);
    expect(db.events.lastSeq()).toBe(3);
    expect(db.events.last(['space.created', 'space.paused'])?.seq).toBe(b.seq);
    expect(db.events.last(['nothing'])).toBeUndefined();
    expect(db.events.list({ after: a.seq }).map((e) => e.seq)).toEqual([2, 3]);
    expect(db.events.list({ types: ['space.paused'] })[0]?.data).toEqual({ why: 'x' });
    expect(db.events.list({ subjectType: 'space', subjectId: 's1' })).toHaveLength(2);
    expect(db.events.list({ limit: 1 })).toHaveLength(1);
  });

  it('rejects updates and deletes', () => {
    const db = openAt(':memory:');
    db.events.append({ type: 'x' });
    expect(() => db.sqlite.prepare(`UPDATE events SET type = 'y'`).run()).toThrow(/append-only/);
    expect(() => db.sqlite.prepare(`DELETE FROM events`).run()).toThrow(/append-only/);
  });

  it('announces appends to subscribers', () => {
    const db = openAt(':memory:');
    const seen: EventRow[] = [];
    const stop = db.events.subscribe((e) => seen.push(e));
    db.events.append({ type: 'a' });
    stop();
    db.events.append({ type: 'b' });
    expect(seen.map((e) => e.type)).toEqual(['a']);
  });

  it('announces events from a transaction only after it commits', () => {
    const db = openAt(':memory:');
    seed(db);
    const seen: string[] = [];
    db.events.subscribe((e) => seen.push(e.type));
    db.transaction(() => {
      db.events.append({ type: 'inside' });
      expect(seen).toEqual([]);
    });
    expect(seen).toEqual(['inside']);
    expect(() =>
      db.transaction(() => {
        db.events.append({ type: 'rolled_back' });
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(seen).toEqual(['inside']);
    expect(db.events.list().map((e) => e.type)).toEqual(['inside']);
  });

  it('keeps writing when a subscriber throws', () => {
    const db = openAt(':memory:');
    db.events.subscribe(() => {
      throw new Error('listener bug');
    });
    expect(() => db.events.append({ type: 'ok' })).not.toThrow();
  });
});

describe('search', () => {
  it('indexes spaces and queue items and keeps the index in sync', () => {
    const db = openAt(':memory:');
    seed(db);
    db.db
      .insert(spaces)
      .values({ id: 's1', projectId: 'p1', title: 'Fix login redirect', branch: 'fix-login', base: 'main' })
      .run();
    db.db
      .insert(queueItems)
      .values({
        id: 'q1',
        kind: 'brief',
        title: 'Dark mode toggle',
        instructions: 'Add a toggle to settings that switches the theme',
        projectId: 'p1',
        position: 1,
      })
      .run();
    expect(db.search.query('login').map((h) => h.ref)).toEqual(['s1']);
    expect(db.search.query('toggl').map((h) => h.ref)).toEqual(['q1']);
    expect(db.search.query('switches theme')[0]).toMatchObject({ kind: 'queue_item', project: 'p1' });
    expect(db.search.query('theme', { kinds: ['space'] })).toEqual([]);

    db.db.update(spaces).set({ title: 'Signup flow', branch: 'signup' }).where(eq(spaces.id, 's1')).run();
    expect(db.search.query('login')).toEqual([]);
    expect(db.search.query('signup').map((h) => h.ref)).toEqual(['s1']);

    db.db.delete(queueItems).where(eq(queueItems.id, 'q1')).run();
    expect(db.search.query('toggle')).toEqual([]);
  });

  it('never fails on odd input', () => {
    const db = openAt(':memory:');
    for (const q of ['"', 'AND OR NOT', '*', '(a', 'col:val', '^x', '']) {
      expect(() => db.search.query(q)).not.toThrow();
    }
    expect(toMatchQuery('  ')).toBeNull();
    expect(toMatchQuery('fix "login')).toBe('"fix" "login"*');
  });

  it('searches what was said in chapters and drops deleted spaces from the index', () => {
    const db = openAt(':memory:');
    seed(db);
    db.db.insert(spaces).values({ id: 's1', projectId: 'p1', title: 'T', branch: 'b', base: 'main' }).run();
    db.db.insert(chapters).values({ id: 'c1', spaceId: 's1', seq: 1 }).run();
    db.db.insert(chapters).values({ id: 'c2', spaceId: 's1', seq: 2 }).run();
    db.db
      .insert(transcript)
      .values([
        { spaceId: 's1', chapterId: 'c1', kind: 'user', text: 'Round yearly prices to whole euros' },
        { spaceId: 's1', chapterId: 'c1', kind: 'tool_use', text: 'Read prices.ts' },
        { spaceId: 's1', chapterId: 'c2', kind: 'assistant', text: 'The rounding now happens in PriceTag' },
      ])
      .run();
    expect(
      db.search
        .transcript('round')
        .map((h) => h.chapterId)
        .sort(),
    ).toEqual(['c1', 'c2']);
    expect(db.search.transcript('prices', { chapterId: 'c1' })[0]).toMatchObject({
      spaceId: 's1',
      chapterId: 'c1',
    });
    expect(db.search.transcript('prices', { spaceId: 'nope' })).toEqual([]);
    // Tool calls are not indexed.
    expect(db.search.transcript('ts')).toEqual([]);
    db.db.delete(spaces).where(eq(spaces.id, 's1')).run();
    expect(db.search.transcript('round')).toEqual([]);
  });
});
