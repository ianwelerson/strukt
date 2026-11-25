import Sqlite from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const pkgDir = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'strukt-migrations-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('migrations', () => {
  it('match the schema (run `pnpm --filter @strukt/db db:generate` after changing it)', () => {
    const out = join(dir, 'migrations');
    cpSync(join(pkgDir, 'migrations'), out, { recursive: true });
    const before = readdirSync(out).sort();
    const bin = join(pkgDir, 'node_modules', 'drizzle-kit', 'bin.cjs');
    // drizzle-kit prefixes --out with './', so it has to be relative.
    const result = execFileSync(
      process.execPath,
      [bin, 'generate', '--dialect', 'sqlite', '--schema', './src/schema.ts', '--out', relative(pkgDir, out)],
      { cwd: pkgDir, encoding: 'utf8', timeout: 60_000 },
    );
    expect(readdirSync(out).sort(), result).toEqual(before);
  }, 60_000);

  it('keeps every workflow when ids become per project (0025)', () => {
    // The migrations up to 0024, with workflows in the old shape.
    const old = join(dir, 'before-0025');
    cpSync(join(pkgDir, 'migrations'), old, { recursive: true });
    const journalFile = join(old, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as { entries: { tag: string }[] };
    journal.entries = journal.entries.filter((e) => e.tag < '0025');
    writeFileSync(journalFile, JSON.stringify(journal));
    const sqlite = new Sqlite(':memory:');
    sqlite.pragma('foreign_keys = ON');
    const db = drizzle({ client: sqlite });
    migrate(db, { migrationsFolder: old });
    sqlite.exec(`INSERT INTO repos (id, path) VALUES ('r1', '/code/a'), ('r2', '/code/b');
      INSERT INTO projects (id, repo_id, name) VALUES ('p1', 'r1', 'a'), ('p2', 'r2', 'b');
      INSERT INTO workflows (id, project_id, name, yaml) VALUES
        ('release', 'p1', 'Release', 'name: Release'), ('wf_app', NULL, 'Team', 'name: Team');`);

    migrate(db, { migrationsFolder: join(pkgDir, 'migrations') });
    const rows = sqlite.prepare('SELECT id, project_id AS p, name FROM workflows ORDER BY id').all();
    expect(rows).toEqual([
      { id: 'release', p: 'p1', name: 'Release' },
      { id: 'wf_app', p: null, name: 'Team' },
    ]);
    // The same id now fits in another project, but not twice in one.
    const add = sqlite.prepare(
      "INSERT INTO workflows (id, project_id, name, yaml) VALUES (?, ?, 'X', 'name: X')",
    );
    add.run('release', 'p2');
    expect(() => add.run('release', 'p1')).toThrow(/UNIQUE/);
    expect(() => add.run('wf_app', null)).toThrow(/UNIQUE/);
    sqlite.close();
  });

  it('keeps every project when the unused config location column goes (0035)', () => {
    const old = join(dir, 'before-0035');
    cpSync(join(pkgDir, 'migrations'), old, { recursive: true });
    const journalFile = join(old, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as { entries: { tag: string }[] };
    journal.entries = journal.entries.filter((e) => e.tag < '0035');
    writeFileSync(journalFile, JSON.stringify(journal));
    const sqlite = new Sqlite(':memory:');
    sqlite.pragma('foreign_keys = ON');
    const db = drizzle({ client: sqlite });
    migrate(db, { migrationsFolder: old });
    sqlite.exec(`INSERT INTO repos (id, path) VALUES ('r1', '/code/a');
      INSERT INTO projects (id, repo_id, name, config_location) VALUES ('p1', 'r1', 'a', 'local');
      INSERT INTO spaces (id, project_id, title, branch, base) VALUES ('s1', 'p1', 'one', 'one', 'main');`);

    migrate(db, { migrationsFolder: join(pkgDir, 'migrations') });
    expect(sqlite.prepare('SELECT id, name FROM projects').all()).toEqual([{ id: 'p1', name: 'a' }]);
    const columns = sqlite.prepare('PRAGMA table_info(projects)').all() as { name: string }[];
    expect(columns.map((c) => c.name)).not.toContain('config_location');
    expect(sqlite.prepare('SELECT id FROM spaces').all()).toEqual([{ id: 's1' }]);
    sqlite.close();
  });
});
