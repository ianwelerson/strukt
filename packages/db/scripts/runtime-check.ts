/**
 * Opens a database with the real driver and prints what works, as JSON.
 * Run under Node and under Electron's Node (`ELECTRON_RUN_AS_NODE=1 electron --import tsx …`);
 * src/runtime.test.ts does both.
 */
import { openDatabase } from '../src/index';

const file = process.argv[2];
if (!file) throw new Error('usage: runtime-check <db file>');

const db = openDatabase({ file });
const journal = db.sqlite.pragma('journal_mode', { simple: true });
db.sqlite.prepare(`INSERT INTO repos (id, path) VALUES ('r1', '/tmp/r1')`).run();
db.sqlite.prepare(`INSERT INTO projects (id, repo_id, name) VALUES ('p1', 'r1', 'web')`).run();
db.sqlite
  .prepare(
    `INSERT INTO spaces (id, project_id, title, branch, base) VALUES ('s1', 'p1', 'Fix login redirect', 'fix-login', 'main')`,
  )
  .run();
const event = db.events.append({ type: 'runtime.checked' });
const hits = db.search.query('login');
db.close();

process.stdout.write(
  JSON.stringify({
    node: process.versions.node,
    modules: process.versions.modules,
    electron: process.versions.electron ?? null,
    journal,
    eventSeq: event.seq,
    hits: hits.map((h) => h.ref),
  }),
);
