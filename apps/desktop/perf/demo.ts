/**
 * Seeds a demo workspace for showing and trying the app: `pnpm demo:seed <folder>`.
 *
 * It makes two repos with a few weeks of history from a small team building "Harbor" (a
 * waitlist, prospects, pricing and a board), local bare repos standing in for the code host,
 * projects with an environment, spaces in every state (with commits, uncommitted changes, notes
 * and PRs), briefs in the queue, a read-only MCP server with project and Home dashboards, and a
 * few AI conversations. The engine runs in demo mode (STRUKT_DEMO=1): the tracker and the code
 * host are the in-memory ones from @strukt/daemon/demo, and the agent is the scripted fake, so
 * nothing reaches a real account and no AI tokens are spent.
 *
 *   STRUKT_HOME=/tmp/sdemo/h pnpm demo:seed /tmp/sdemo        (add --reset to start over)
 *   STRUKT_HOME=/tmp/sdemo/h STRUKT_DEMO=1 pnpm dev
 *
 * The folder holds `code/` (the repos, and the demo's code folder), `remotes/` (the host's bare
 * repos, one of them not cloned yet) and the MCP server. `<STRUKT_HOME>/demo.json` tells the engine
 * where `remotes/` is.
 * STRUKT_HOME defaults to `<folder>/h`; keep it short, the engine's socket path has a limit.
 */
import { connectDaemon, stopDaemon, type DaemonClient } from '@strukt/api';
import { DEMO_BRANCHES, DEMO_HOST_ID, DEMO_OWNER, DEMO_TRACKER_ID, demoPrs } from '@strukt/providers/testing';
import { DashboardSpecSchema, struktPaths } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const MARK = '.strukt-demo';
const ROOT = path.resolve(import.meta.dirname, '../../..');
const CLI = path.join(ROOT, 'apps/cli/bin/strukt.js');
const MCP_SOURCE = path.join(import.meta.dirname, 'demo-mcp.mjs');

const HOUR = 3_600_000;

const PEOPLE: Record<string, [string, string]> = {
  maya: ['Maya Okafor', 'maya@harbor.example'],
  jonas: ['Jonas Weber', 'jonas@harbor.example'],
  lena: ['Lena Martins', 'lena@harbor.example'],
  priya: ['Priya Raman', 'priya@harbor.example'],
  tomasz: ['Tomasz Kowalski', 'tomasz@harbor.example'],
  you: ['You', 'you@harbor.example'],
};

// ---------- arguments ----------

const args = process.argv.slice(2);
const reset = args.includes('--reset');
const folder = path.resolve(args.find((a) => !a.startsWith('--')) ?? '/tmp/sdemo');
const home = path.resolve(process.env.STRUKT_HOME ?? path.join(folder, 'h'));
if (struktPaths(home).socket.length > 100) {
  console.error(
    `STRUKT_HOME is too long for the engine's socket: ${home}. Use a short folder like /tmp/sdemo/h.`,
  );
  process.exit(1);
}

const env: NodeJS.ProcessEnv = { ...process.env, STRUKT_HOME: home, STRUKT_DEMO: '1' };
const cli = (...a: string[]) =>
  execFileSync(process.execPath, [CLI, ...a], { env, stdio: 'pipe' }).toString();

// ---------- git ----------

function git(cwd: string, a: string[], who: keyof typeof PEOPLE = 'you', at?: number): string {
  const [name, email] = PEOPLE[who]!;
  const date = at ? new Date(at).toISOString() : undefined;
  return execFileSync('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...a], {
    cwd,
    stdio: 'pipe',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email,
      ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
    },
  }).toString();
}

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text.endsWith('\n') ? text : `${text}\n`);
  }
}

interface Commit {
  who: keyof typeof PEOPLE;
  hoursAgo: number;
  message: string;
  files: Record<string, string>;
}

function commit(repo: string, c: Commit, now: number): void {
  write(repo, c.files);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', c.message], c.who, now - c.hoursAgo * HOUR);
}

/** A bare repo standing in for the host, with `main` (and more) pushed, as origin. */
function publish(repo: string, owner: string, name: string, extraBranches: string[] = []): string {
  const bare = path.join(folder, 'remotes', owner, `${name}.git`);
  mkdirSync(path.dirname(bare), { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  git(repo, ['remote', 'add', 'origin', bare]);
  git(repo, ['push', '-q', 'origin', 'main', ...extraBranches]);
  git(repo, ['fetch', '-q', 'origin']);
  git(repo, ['remote', 'set-head', 'origin', 'main']);
  git(repo, ['branch', '-q', '--set-upstream-to=origin/main', 'main']);
  return bare;
}

/** What the host shows under a repo's name. */
function describeRepo(bare: string, text: string): void {
  writeFileSync(path.join(bare, 'description'), `${text}\n`);
}

/** Someone else's PR: a branch off main with their commit, pushed as a branch and as refs/pull/<n>/head. */
function pushPr(repo: string, number: number, head: string, c: Commit, now: number): void {
  git(repo, ['checkout', '-q', '-b', head, 'main']);
  commit(repo, c, now);
  git(repo, ['push', '-q', 'origin', `${head}:refs/heads/${head}`, `${head}:refs/pull/${number}/head`]);
  git(repo, ['checkout', '-q', 'main']);
  git(repo, ['branch', '-q', '-D', head]);
}

// ---------- the harbor monorepo ----------

const FAVICON = (color: string, letter: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${color}"/><text x="16" y="22" font-family="system-ui" font-size="17" font-weight="700" text-anchor="middle" fill="#fff">${letter}</text></svg>`;

const harborBase: Record<string, string> = {
  'package.json': JSON.stringify(
    {
      name: 'harbor',
      private: true,
      packageManager: 'pnpm@10.12.1',
      scripts: { dev: 'turbo dev', build: 'turbo build', lint: 'turbo lint', test: 'turbo test' },
      devDependencies: { turbo: '^2.5.0', typescript: '^5.9.2' },
    },
    null,
    2,
  ),
  'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  - 'packages/*'",
  'turbo.json': JSON.stringify(
    {
      tasks: { dev: { cache: false, persistent: true }, build: { outputs: ['dist/**'] }, test: {}, lint: {} },
    },
    null,
    2,
  ),
  '.gitignore': 'node_modules\ndist\n.env\n.turbo',
  'README.md': `# Harbor

Prospects, a pipeline board and a public waitlist for small sales teams.

| App | What it is | Run |
| --- | --- | --- |
| \`apps/web\` | The web app: board, prospects, pricing | \`pnpm --filter web dev\` |
| \`apps/api\` | The HTTP API and background jobs | \`pnpm --filter api dev\` |

Copy \`.env.example\` to \`.env\` in each app before the first run.
`,
  'apps/web/package.json': JSON.stringify(
    {
      name: 'web',
      private: true,
      type: 'module',
      scripts: { dev: 'vite --port $PORT', build: 'vite build', test: 'vitest run', lint: 'eslint src' },
      dependencies: { react: '^19.1.0', 'react-dom': '^19.1.0' },
      devDependencies: { vite: '^7.0.0', vitest: '^3.2.0' },
    },
    null,
    2,
  ),
  'apps/web/.env.example': 'VITE_API_URL=http://localhost:4000',
  'apps/web/public/favicon.svg': FAVICON('#2f80ed', 'H'),
  'apps/web/index.html':
    '<!doctype html>\n<html lang="en">\n  <head><meta charset="utf-8" /><link rel="icon" href="/favicon.svg" /><title>Harbor</title></head>\n  <body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>\n</html>',
  'apps/web/src/main.tsx': `import { createRoot } from 'react-dom/client';
import { App } from './App';

createRoot(document.getElementById('root')!).render(<App />);
`,
  'apps/web/src/App.tsx': `import { Board } from './board/Board';
import { Pricing } from './pricing';
import { ProspectsTable } from './prospects/ProspectsTable';

export function App() {
  const page = location.pathname;
  if (page.startsWith('/pricing')) return <Pricing />;
  if (page.startsWith('/prospects')) return <ProspectsTable />;
  return <Board />;
}
`,
  'apps/web/src/money.ts': `export type Interval = 'month' | 'year';

/** Formats a plan price for the pricing cards. */
export function formatPrice(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}
`,
  'apps/web/src/pricing.tsx': `import { useState } from 'react';
import { formatPrice, type Interval } from './money';

const PLANS = [
  { id: 'starter', name: 'Starter', month: 900, year: 9000, seats: 'Up to 3 people' },
  { id: 'team', name: 'Team', month: 2900, year: 29000, seats: 'Up to 20 people' },
  { id: 'business', name: 'Business', month: 7900, year: 79000, seats: 'Unlimited people, SSO' },
];

export function Pricing() {
  const [interval, setInterval] = useState<Interval>('month');
  return (
    <main className="pricing">
      <h1>Simple pricing</h1>
      <div role="tablist">
        <button onClick={() => setInterval('month')} aria-selected={interval === 'month'}>Monthly</button>
        <button onClick={() => setInterval('year')} aria-selected={interval === 'year'}>Yearly</button>
      </div>
      <div className="plans">
        {PLANS.map((p) => (
          <article key={p.id}>
            <h2>{p.name}</h2>
            <p className="price">{formatPrice(interval === 'month' ? p.month : p.year)}</p>
            <p className="per">/month</p>
            <p>{p.seats}</p>
          </article>
        ))}
      </div>
    </main>
  );
}
`,
  'apps/web/src/board/Board.tsx': `import { useState } from 'react';
import { Column } from './Column';
import type { Card, Stage } from './types';

const STAGES: Stage[] = ['Lead', 'Contacted', 'Demo', 'Proposal', 'Won'];

export function Board({ cards = [] as Card[] }) {
  const [owner, setOwner] = useState<string | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const shown = cards.filter((c) => (!owner || c.owner === owner) && (!tag || c.tags.includes(tag)));
  return (
    <section className="board">
      <header>
        <select value={owner ?? ''} onChange={(e) => setOwner(e.target.value || null)}>
          <option value="">Everyone</option>
        </select>
        <input placeholder="Tag" value={tag ?? ''} onChange={(e) => setTag(e.target.value || null)} />
      </header>
      {STAGES.map((s) => (
        <Column key={s} stage={s} cards={shown.filter((c) => c.stage === s)} />
      ))}
    </section>
  );
}
`,
  'apps/web/src/board/Column.tsx': `import type { Card, Stage } from './types';

export function Column({ stage, cards }: { stage: Stage; cards: Card[] }) {
  return (
    <div className="column">
      <h3>
        {stage} <span>{cards.length}</span>
      </h3>
      {cards.map((c) => (
        <div key={c.id} className="card">
          <strong>{c.company}</strong>
          <span>{c.owner}</span>
        </div>
      ))}
    </div>
  );
}
`,
  'apps/web/src/board/types.ts': `export type Stage = 'Lead' | 'Contacted' | 'Demo' | 'Proposal' | 'Won';

export interface Card {
  id: string;
  company: string;
  owner: string;
  stage: Stage;
  tags: string[];
  value: number;
}
`,
  'apps/web/src/prospects/ProspectsTable.tsx': `import { useProspects } from './useProspects';

export function ProspectsTable() {
  const { prospects, loading } = useProspects();
  if (loading) return <p>Loading…</p>;
  return (
    <table className="prospects">
      <thead>
        <tr><th>Name</th><th>Company</th><th>Stage</th><th>Owner</th></tr>
      </thead>
      <tbody>
        {prospects.map((p) => (
          <tr key={p.id}><td>{p.name}</td><td>{p.company}</td><td>{p.stage}</td><td>{p.owner}</td></tr>
        ))}
      </tbody>
    </table>
  );
}
`,
  'apps/web/src/prospects/useProspects.ts': `import { useEffect, useState } from 'react';

export interface Prospect {
  id: string;
  name: string;
  company: string;
  stage: string;
  owner: string;
}

export function useProspects() {
  const [prospects, setProspects] = useState<Prospect[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    fetch(\`\${import.meta.env.VITE_API_URL}/prospects\`)
      .then((r) => r.json())
      .then((rows: Prospect[]) => setProspects(rows))
      .finally(() => setLoading(false));
  }, []);
  return { prospects, loading };
}
`,
  'apps/api/package.json': JSON.stringify(
    {
      name: 'api',
      private: true,
      type: 'module',
      scripts: { dev: 'tsx watch src/server.ts', build: 'tsc -p .', test: 'vitest run', lint: 'eslint src' },
      dependencies: { pg: '^8.16.0', ioredis: '^5.6.0', zod: '^4.0.0' },
      devDependencies: { tsx: '^4.20.0', vitest: '^3.2.0' },
    },
    null,
    2,
  ),
  'apps/api/.env.example':
    'PORT=4000\nDATABASE_URL=postgres://localhost/harbor\nREDIS_URL=redis://localhost:6379',
  'apps/api/src/server.ts': `import { createServer } from 'node:http';
import { route } from './router';

const port = Number(process.env.PORT ?? 4000);
createServer((req, res) => void route(req, res)).listen(port, () => {
  console.log(\`api listening on \${port}\`);
});
`,
  'apps/api/src/router.ts': `import type { IncomingMessage, ServerResponse } from 'node:http';
import { listProspects, getProspect } from './routes/prospects';
import { joinWaitlist } from './routes/waitlist';

export async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/waitlist') return joinWaitlist(req, res);
  if (req.method === 'GET' && url.pathname === '/prospects') return listProspects(req, res);
  const one = /^\\/prospects\\/([\\w-]+)$/.exec(url.pathname);
  if (req.method === 'GET' && one) return getProspect(one[1]!, res);
  res.writeHead(404).end();
}
`,
  'apps/api/src/db.ts': `import pg from 'pg';

export const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });

export async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const { rows } = await db.query(sql, params);
  return rows as T[];
}
`,
  'apps/api/src/routes/prospects.ts': `import type { IncomingMessage, ServerResponse } from 'node:http';
import { query } from '../db';

export async function listProspects(_req: IncomingMessage, res: ServerResponse) {
  const rows = await query('select id, name, company, stage, owner from prospects order by updated_at desc limit 200');
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(rows));
}

export async function getProspect(id: string, res: ServerResponse) {
  const [prospect] = await query('select * from prospects where id = $1', [id]);
  if (!prospect) return res.writeHead(404).end();
  const notes = await query('select * from notes where prospect_id = $1 order by created_at desc', [id]);
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...prospect, notes }));
}
`,
  'apps/api/src/routes/waitlist.ts': `import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { query } from '../db';
import { readJson } from '../body';

const Join = z.object({ name: z.string().min(1).max(120), email: z.email(), company: z.string().max(120).optional() });

export async function joinWaitlist(req: IncomingMessage, res: ServerResponse) {
  const parsed = Join.safeParse(await readJson(req));
  if (!parsed.success) return res.writeHead(400).end(JSON.stringify({ error: 'Check your name and email.' }));
  const { name, email, company } = parsed.data;
  await query('insert into waitlist (name, email, company) values ($1, $2, $3) on conflict (email) do nothing', [name, email, company]);
  res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }));
}
`,
  'apps/api/src/body.ts': `import type { IncomingMessage } from 'node:http';

export async function readJson(req: IncomingMessage): Promise<unknown> {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
`,
};

function harborHistory(): Commit[] {
  return [
    {
      who: 'maya',
      hoursAgo: 26 * 24,
      message: 'chore: set up the monorepo with web and api',
      files: harborBase,
    },
    {
      who: 'jonas',
      hoursAgo: 25 * 24,
      message: 'feat(api): prospects list and detail',
      files: {
        'apps/api/migrations/001_prospects.sql':
          "create table prospects (\n  id text primary key,\n  name text not null,\n  company text,\n  stage text not null default 'Lead',\n  owner text,\n  updated_at timestamptz not null default now()\n);\n\ncreate table notes (\n  id bigserial primary key,\n  prospect_id text not null references prospects(id),\n  body text not null,\n  created_at timestamptz not null default now()\n);",
      },
    },
    {
      who: 'tomasz',
      hoursAgo: 23 * 24,
      message: 'feat(web): pipeline board with stages',
      files: {
        'apps/web/src/board/board.css':
          '.board { display: grid; grid-auto-flow: column; gap: 12px; }\n.column { background: var(--surface); border-radius: 8px; padding: 8px; }\n.card { padding: 8px 10px; border-radius: 6px; background: var(--card); }',
      },
    },
    {
      who: 'lena',
      hoursAgo: 21 * 24,
      message: 'feat(web): pricing page',
      files: {
        'apps/web/src/pricing.css':
          '.plans { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }\n.price { font-size: 32px; font-weight: 700; }\n.per { color: var(--muted); }',
      },
    },
    {
      who: 'jonas',
      hoursAgo: 19 * 24,
      message: 'feat(api): waitlist endpoint',
      files: {
        'apps/api/migrations/002_waitlist.sql':
          'create table waitlist (\n  id bigserial primary key,\n  name text not null,\n  email text not null unique,\n  company text,\n  source text,\n  created_at timestamptz not null default now()\n);',
      },
    },
    {
      who: 'priya',
      hoursAgo: 17 * 24,
      message: 'feat(api): mailer with templates',
      files: {
        'apps/api/src/mailer.ts':
          "export interface Mail {\n  to: string;\n  template: 'invite' | 'waitlist' | 'reset';\n  data: Record<string, string>;\n}\n\nexport async function send(mail: Mail): Promise<void> {\n  // Sent through the email provider's HTTP API in production; logged in development.\n  console.log('mail', mail.template, mail.to);\n}",
        'apps/api/templates/invite.txt':
          '{{inviter}} invited you to {{workspace}} on Harbor.\n\nJoin here: {{link}}',
      },
    },
    {
      who: 'you',
      hoursAgo: 15 * 24,
      message: 'fix(api): mark the session cookie SameSite=Lax',
      files: {
        'apps/api/src/session.ts':
          "export const SESSION_COOKIE = 'harbor_session';\n\nexport function sessionCookie(value: string): string {\n  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`;\n}",
      },
    },
    {
      who: 'tomasz',
      hoursAgo: 13 * 24,
      message: 'feat(web): invite teammates from the board',
      files: {
        'apps/web/src/board/InviteButton.tsx':
          'export function InviteButton({ onInvite }: { onInvite: (email: string) => void }) {\n  return (\n    <form onSubmit={(e) => { e.preventDefault(); onInvite(new FormData(e.currentTarget).get(\'email\') as string); }}>\n      <input name="email" type="email" placeholder="teammate@company.com" required />\n      <button>Invite</button>\n    </form>\n  );\n}',
      },
    },
    {
      who: 'jonas',
      hoursAgo: 11 * 24,
      message: 'fix(api): search prospects without accents',
      files: {
        'apps/api/migrations/003_unaccent.sql':
          'create extension if not exists unaccent;\ncreate index prospects_name_unaccent on prospects (unaccent(lower(name)));',
      },
    },
    {
      who: 'priya',
      hoursAgo: 9 * 24,
      message: 'fix(api): typo in the invite email',
      files: {
        'apps/api/templates/invite.txt':
          '{{inviter}} invited you to join {{workspace}} on Harbor.\n\nJoin here: {{link}}',
      },
    },
    {
      who: 'maya',
      hoursAgo: 7 * 24,
      message: 'ci: lint, typecheck and tests on every push',
      files: {
        '.ci/pipeline.yml':
          'steps:\n  - name: lint\n    run: pnpm lint\n  - name: typecheck\n    run: pnpm -r exec tsc --noEmit\n  - name: test (api)\n    run: pnpm --filter api test\n  - name: test (web)\n    run: pnpm --filter web test',
      },
    },
    {
      who: 'lena',
      hoursAgo: 5 * 24,
      message: 'feat(web): waitlist form on the landing page',
      files: {
        'apps/web/src/waitlist/WaitlistForm.tsx':
          'import { useState } from \'react\';\n\nexport function WaitlistForm() {\n  const [sent, setSent] = useState(false);\n  if (sent) return <p>You\'re on the list. We\'ll write when your spot opens.</p>;\n  return (\n    <form\n      onSubmit={async (e) => {\n        e.preventDefault();\n        const body = Object.fromEntries(new FormData(e.currentTarget));\n        await fetch(`${import.meta.env.VITE_API_URL}/waitlist`, { method: \'POST\', body: JSON.stringify(body) });\n        setSent(true);\n      }}\n    >\n      <input name="name" placeholder="Your name" required />\n      <input name="email" type="email" placeholder="Work email" required />\n      <input name="company" placeholder="Company" />\n      <button>Join the waitlist</button>\n    </form>\n  );\n}',
      },
    },
    {
      who: 'tomasz',
      hoursAgo: 3 * 24,
      message: 'perf(web): render only visible cards on big boards',
      files: {
        'apps/web/src/board/visible.ts':
          'export function visibleRange(scrollTop: number, height: number, row = 64): [number, number] {\n  const first = Math.max(0, Math.floor(scrollTop / row) - 4);\n  return [first, first + Math.ceil(height / row) + 8];\n}',
      },
    },
    {
      who: 'jonas',
      hoursAgo: 2 * 24,
      message: 'feat(api): retry webhook deliveries',
      files: {
        'apps/api/src/webhooks.ts':
          "export const RETRY_DELAYS_MS = [10_000, 60_000, 300_000, 1_800_000];\n\nexport async function deliver(url: string, body: unknown, attempt = 0): Promise<boolean> {\n  const res = await fetch(url, { method: 'POST', body: JSON.stringify(body) }).catch(() => null);\n  if (res?.ok) return true;\n  const delay = RETRY_DELAYS_MS[attempt];\n  if (delay === undefined) return false;\n  await new Promise((r) => setTimeout(r, delay));\n  return deliver(url, body, attempt + 1);\n}",
      },
    },
    {
      who: 'maya',
      hoursAgo: 20,
      message: 'docs: how to run the apps locally',
      files: {
        'CONTRIBUTING.md':
          '# Contributing\n\n1. `pnpm install`\n2. Copy `.env.example` to `.env` in `apps/web` and `apps/api`\n3. `pnpm dev` runs both apps\n\nOpen PRs against `main`. CI runs lint, typecheck and both test suites.',
      },
    },
  ];
}

// The other people's PRs, each with a real change for Code Review to check out.
const PR_CHANGES: Record<number, Commit> = {
  41: {
    who: 'jonas',
    hoursAgo: 3,
    message: 'perf(api): stream the prospects export',
    files: {
      'apps/api/src/routes/export.ts':
        "import type { ServerResponse } from 'node:http';\nimport Cursor from 'pg-cursor';\nimport { db } from '../db';\n\nconst HEADER = 'id,name,company,stage,owner\\n';\nconst csv = (v: unknown) => `\"${String(v ?? '').replaceAll('\"', '\"\"')}\"`;\n\n/** Streams every prospect as CSV, 500 rows at a time, so memory stays flat. */\nexport async function exportProspects(res: ServerResponse) {\n  const client = await db.connect();\n  try {\n    const cursor = client.query(new Cursor('select id, name, company, stage, owner from prospects order by id'));\n    res.writeHead(200, { 'content-type': 'text/csv' });\n    res.write(HEADER);\n    for (;;) {\n      const rows = await cursor.read(500);\n      if (!rows.length) break;\n      res.write(rows.map((r) => [r.id, r.name, r.company, r.stage, r.owner].map(csv).join(',')).join('\\n') + '\\n');\n    }\n    res.end();\n  } finally {\n    client.release();\n  }\n}",
    },
  },
  42: {
    who: 'lena',
    hoursAgo: 4,
    message: 'feat(web): show yearly savings on pricing cards',
    files: {
      'apps/web/src/pricing.tsx': harborBase['apps/web/src/pricing.tsx']!.replace(
        '            <p>{p.seats}</p>',
        '            {interval === \'year\' && <p className="save">Save 17%</p>}\n            <p>{p.seats}</p>',
      ),
      'apps/web/src/pricing.css': '.save { color: var(--ok); font-weight: 600; }',
    },
  },
  43: {
    who: 'jonas',
    hoursAgo: 26,
    message: 'perf(api): index notes by prospect and page them',
    files: {
      'apps/api/migrations/004_notes_index.sql':
        'create index concurrently notes_prospect_created on notes (prospect_id, created_at desc);',
      'apps/api/src/routes/prospects.ts': harborBase['apps/api/src/routes/prospects.ts']!.replace(
        "order by created_at desc', [id]",
        "order by created_at desc limit 50', [id]",
      ),
    },
  },
  44: {
    who: 'tomasz',
    hoursAgo: 1,
    message: 'feat(web): keyboard shortcuts on the board (wip)',
    files: {
      'apps/web/src/board/shortcuts.ts':
        "export function onBoardKey(e: KeyboardEvent, move: (dx: number, dy: number) => void) {\n  if (e.key === 'j') move(0, 1);\n  if (e.key === 'k') move(0, -1);\n  if (e.shiftKey && e.key === 'ArrowRight') move(1, 0);\n  if (e.shiftKey && e.key === 'ArrowLeft') move(-1, 0);\n}",
    },
  },
  45: {
    who: 'maya',
    hoursAgo: 48,
    message: 'chore(deps): bump the http framework to 5.2.0',
    files: {
      'apps/api/package.json': harborBase['apps/api/package.json']!.replace(
        '"zod": "^4.0.0"',
        '"zod": "^4.0.0",\n    "http-framework": "^5.2.0"',
      ),
    },
  },
  46: {
    who: 'priya',
    hoursAgo: 6,
    message: 'feat(api): send the waitlist confirmation',
    files: {
      'apps/api/templates/waitlist.txt':
        "Hi {{name}},\n\nYou're on the Harbor waitlist, number {{position}} in line. We'll write as soon as your spot opens.\n\nThe Harbor team",
      'apps/api/src/routes/waitlist.ts': harborBase['apps/api/src/routes/waitlist.ts']!.replace(
        "import { readJson } from '../body';",
        "import { readJson } from '../body';\nimport { send } from '../mailer';",
      ).replace(
        '  res.writeHead(201',
        "  const [{ position }] = await query<{ position: number }>('select count(*)::int as position from waitlist');\n  await send({ to: email, template: 'waitlist', data: { name, position: String(position) } });\n  res.writeHead(201",
      ),
    },
  },
};

// ---------- the docs repo ----------

const docsBase: Record<string, string> = {
  'package.json': JSON.stringify(
    {
      name: 'harbor-docs',
      private: true,
      type: 'module',
      scripts: { dev: 'astro dev --port $PORT', build: 'astro build', check: 'node scripts/links.mjs' },
      dependencies: { astro: '^5.12.0' },
    },
    null,
    2,
  ),
  'public/favicon.svg': FAVICON('#16a085', 'D'),
  'astro.config.mjs':
    "import { defineConfig } from 'astro/config';\n\nexport default defineConfig({ site: 'https://docs.harbor.example' });",
  'README.md': '# Harbor docs\n\nThe guides and API reference at docs.harbor.example. `pnpm dev` to preview.',
  'src/content/guides/index.md':
    '---\ntitle: Welcome to Harbor\n---\n\nHarbor keeps your prospects, your pipeline and your waitlist in one place.\n\n- [Import prospects](./import.md)\n- [Set up your board](./board.md)',
  'src/content/guides/import.md':
    '---\ntitle: Import prospects\n---\n\nUpload a CSV with name, email and company. Harbor matches the columns for you and skips duplicates by email.',
  'scripts/links.mjs':
    "// Fails when a guide links to a page that doesn't exist.\nimport { readdirSync, readFileSync, existsSync } from 'node:fs';\nconst dir = 'src/content/guides';\nlet bad = 0;\nfor (const f of readdirSync(dir)) {\n  for (const [, link] of readFileSync(`${dir}/${f}`, 'utf8').matchAll(/\\]\\(\\.\\/([^)]+)\\)/g)) {\n    if (!existsSync(`${dir}/${link}`)) { console.log(`${f}: ${link}`); bad++; }\n  }\n}\nprocess.exit(bad ? 1 : 0);",
};

function docsHistory(): Commit[] {
  return [
    { who: 'maya', hoursAgo: 20 * 24, message: 'docs: first guides', files: docsBase },
    {
      who: 'priya',
      hoursAgo: 12 * 24,
      message: 'docs: waitlist FAQ',
      files: {
        'src/content/guides/waitlist.md':
          '---\ntitle: The waitlist\n---\n\nAdd the waitlist form to any page. Signups show in Prospects with the source “waitlist”.',
      },
    },
    {
      who: 'lena',
      hoursAgo: 6 * 24,
      message: 'docs: pricing and plans',
      files: {
        'src/content/guides/plans.md':
          '---\ntitle: Plans and billing\n---\n\nStarter, Team and Business. Yearly plans cost ten months.',
      },
    },
    {
      who: 'maya',
      hoursAgo: 30,
      message: 'docs: link check in CI',
      files: {
        '.ci/pipeline.yml':
          'steps:\n  - name: links\n    run: pnpm check\n  - name: build\n    run: pnpm build',
      },
    },
  ];
}

// ---------- dashboards ----------

type Spec = Record<string, unknown>;
const src = (server: string, tool: string, a: Record<string, unknown> = {}, extra: Spec = {}) => ({
  server,
  tool,
  args: a,
  read: { from: 'text-json', path: '$.rows[*]' },
  ...extra,
});
const at = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

function productionDashboard(server: string): Spec {
  return {
    version: 1,
    id: 'production',
    title: 'Production',
    description: 'How Harbor runs in production: deploys, errors, latency and signups.',
    refresh: '1m',
    sources: {
      'signups-today': src(server, 'kpi', { name: 'signups_today' }),
      'error-kpi': src(server, 'kpi', { name: 'error_rate' }),
      'p95-kpi': src(server, 'kpi', { name: 'p95' }),
      'deploys-kpi': src(server, 'kpi', { name: 'deploys_week' }),
      errors: src(server, 'error_rate', { days: 7 }),
      latency: src(server, 'latency', { days: 3 }),
      signups: src(server, 'signups', { days: 14 }),
      monitors: src(server, 'list_monitors', {}, { link: 'url' }),
      deploys: src(server, 'list_deploys', { limit: 12 }, { link: 'url' }),
      ci: src(server, 'ci_runs', { limit: 8, repo: 'harbor' }, { link: 'url' }),
      events: src(server, 'events', {}, { link: 'url' }),
      email: src(server, 'quota', { name: 'email' }),
    },
    widgets: [
      {
        id: 'signups-today',
        type: 'stat',
        ...at(0, 0, 3, 1),
        data: { source: 'signups-today' },
        props: { label: 'Signups today', previous: 'previous', spark: 'spark', note: 'note', good: 'high' },
      },
      {
        id: 'error-rate',
        type: 'stat',
        ...at(3, 0, 3, 1),
        data: { source: 'error-kpi' },
        props: {
          label: 'API error rate',
          format: 'percent',
          previous: 'previous',
          spark: 'spark',
          note: 'note',
          good: 'low',
        },
      },
      {
        id: 'p95',
        type: 'stat',
        ...at(6, 0, 3, 1),
        data: { source: 'p95-kpi' },
        props: {
          label: 'p95 latency',
          unit: 'ms',
          previous: 'previous',
          spark: 'spark',
          note: 'note',
          good: 'low',
        },
      },
      {
        id: 'deploys-week',
        type: 'stat',
        ...at(9, 0, 3, 1),
        data: { source: 'deploys-kpi' },
        props: {
          label: 'Deploys this week',
          previous: 'previous',
          spark: 'spark',
          note: 'note',
          good: 'high',
        },
      },
      {
        id: 'errors-chart',
        type: 'line',
        ...at(0, 1, 8, 3),
        data: { source: 'errors' },
        props: {
          label: 'Error rate, 7 days',
          x: 'time',
          series: [
            { field: 'web', label: 'Web' },
            { field: 'api', label: 'API' },
          ],
          yFormat: 'percent',
        },
      },
      {
        id: 'monitors',
        type: 'status',
        ...at(8, 1, 4, 3),
        data: { source: 'monitors' },
        props: {
          label: 'Monitors',
          name: 'name',
          state: 'state',
          value: 'uptime',
          valueFormat: 'percent',
          statusMap: { up: 'ok', degraded: 'warn', down: 'bad', paused: 'off' },
        },
      },
      {
        id: 'signups-chart',
        type: 'bar',
        ...at(0, 4, 6, 3),
        data: { source: 'signups' },
        props: {
          label: 'Signups and waitlist, 14 days',
          x: 'day',
          series: [
            { field: 'signups', label: 'Signups' },
            { field: 'waitlist', label: 'Waitlist' },
          ],
          stacked: false,
        },
      },
      {
        id: 'latency-chart',
        type: 'line',
        ...at(6, 4, 6, 3),
        data: { source: 'latency' },
        props: {
          label: 'API latency, 3 days',
          x: 'time',
          series: [
            { field: 'p50', label: 'p50' },
            { field: 'p95', label: 'p95' },
          ],
        },
      },
      {
        id: 'section-ship',
        type: 'section',
        ...at(0, 7, 12, 1),
        props: { title: 'Shipping', note: 'Deploys, CI and incidents' },
      },
      {
        id: 'deploys',
        type: 'table',
        ...at(0, 8, 7, 4),
        data: { source: 'deploys' },
        props: {
          label: 'Latest deploys',
          columns: [
            { field: 'title', label: 'Change' },
            { field: 'app', label: 'App' },
            { field: 'env', label: 'Where' },
            { field: 'state', label: 'State', status: true },
            { field: 'author', label: 'By' },
            { field: 'duration', label: 'Took', format: 'duration' },
          ],
          statusMap: { ready: 'ok', building: 'run', failed: 'bad' },
          limit: 8,
        },
      },
      {
        id: 'ci',
        type: 'list',
        ...at(7, 8, 5, 4),
        data: { source: 'ci' },
        props: {
          label: 'CI runs',
          title: 'title',
          meta: 'branch',
          status: 'state',
          statusMap: { passed: 'ok', failed: 'bad', running: 'run' },
          time: 'time',
          limit: 6,
        },
      },
      {
        id: 'events',
        type: 'timeline',
        ...at(0, 12, 8, 2),
        data: { source: 'events' },
        props: {
          label: 'Deploys and incidents',
          time: 'time',
          end: 'end',
          title: 'title',
          kind: 'kind',
          kinds: [
            { value: 'deploy', label: 'Deploy' },
            { value: 'incident', label: 'Incident' },
          ],
        },
      },
      {
        id: 'email-quota',
        type: 'progress',
        ...at(8, 12, 4, 2),
        data: { source: 'email' },
        props: {
          label: 'Emails sent this month',
          value: 'value',
          maxField: 'max',
          unit: 'emails',
          note: 'note',
        },
      },
    ],
  };
}

function docsDashboard(server: string): Spec {
  return {
    version: 1,
    id: 'docs-site',
    title: 'Docs site',
    refresh: '5m',
    sources: {
      views: src(server, 'kpi', { name: 'page_views' }),
      links: src(server, 'kpi', { name: 'broken_links' }),
      search: src(server, 'kpi', { name: 'search_no_results' }),
      builds: src(server, 'ci_runs', { limit: 8, repo: 'harbor-docs' }, { link: 'url' }),
      monitors: src(server, 'list_monitors', {}, { link: 'url' }),
    },
    widgets: [
      {
        id: 'views',
        type: 'stat',
        ...at(0, 0, 4, 1),
        data: { source: 'views' },
        props: {
          label: 'Page views, 7 days',
          previous: 'previous',
          spark: 'spark',
          note: 'note',
          good: 'high',
        },
      },
      {
        id: 'links',
        type: 'stat',
        ...at(4, 0, 4, 1),
        data: { source: 'links' },
        props: { label: 'Broken links', previous: 'previous', spark: 'spark', note: 'note', good: 'low' },
      },
      {
        id: 'search',
        type: 'stat',
        ...at(8, 0, 4, 1),
        data: { source: 'search' },
        props: {
          label: 'Searches with no results',
          previous: 'previous',
          spark: 'spark',
          note: 'note',
          good: 'low',
        },
      },
      {
        id: 'builds',
        type: 'list',
        ...at(0, 1, 7, 3),
        data: { source: 'builds' },
        props: {
          label: 'Builds',
          title: 'title',
          meta: 'author',
          status: 'state',
          statusMap: { passed: 'ok', failed: 'bad', running: 'run' },
          time: 'time',
        },
      },
      {
        id: 'site',
        type: 'status',
        ...at(7, 1, 5, 3),
        data: { source: 'monitors', filter: { name: { in: ['docs.harbor.example', 'Search index'] } } },
        props: {
          label: 'Site',
          value: 'uptime',
          valueFormat: 'percent',
          statusMap: { up: 'ok', degraded: 'warn', down: 'bad' },
        },
      },
      {
        id: 'notes',
        type: 'text',
        ...at(0, 4, 12, 1),
        props: {
          label: 'Writing guide',
          markdown:
            'Guides use plain words and short steps. Screenshots at 2x, light theme. See [the style guide](https://docs.harbor.example/style).',
        },
      },
    ],
  };
}

function homeDashboard(server: string): Spec {
  return {
    version: 1,
    id: 'harbor-overview',
    title: 'Harbor at a glance',
    description: 'The business and the service in one view.',
    refresh: '5m',
    sources: {
      mrr: src(server, 'kpi', { name: 'mrr' }),
      workspaces: src(server, 'kpi', { name: 'active_workspaces' }),
      waitlist: src(server, 'kpi', { name: 'waitlist' }),
      uptime: src(server, 'kpi', { name: 'uptime' }),
      revenue: src(server, 'revenue', { months: 12 }),
      signups: src(server, 'signups', { days: 14 }),
      monitors: src(server, 'list_monitors', {}, { link: 'url' }),
      incidents: src(server, 'list_incidents', {}, { link: 'url' }),
      deploys: src(server, 'list_deploys', { limit: 10 }, { link: 'url' }),
      'ci-quota': src(server, 'quota', { name: 'ci_minutes' }),
    },
    widgets: [
      {
        id: 'mrr',
        type: 'stat',
        ...at(0, 0, 3, 1),
        data: { source: 'mrr' },
        props: {
          label: 'Monthly revenue',
          format: 'money',
          previous: 'previous',
          spark: 'spark',
          note: 'note',
          good: 'high',
        },
      },
      {
        id: 'workspaces',
        type: 'stat',
        ...at(3, 0, 3, 1),
        data: { source: 'workspaces' },
        props: {
          label: 'Active workspaces',
          previous: 'previous',
          spark: 'spark',
          note: 'note',
          good: 'high',
        },
      },
      {
        id: 'waitlist',
        type: 'stat',
        ...at(6, 0, 3, 1),
        data: { source: 'waitlist' },
        props: { label: 'On the waitlist', previous: 'previous', spark: 'spark', note: 'note', good: 'high' },
      },
      {
        id: 'uptime',
        type: 'stat',
        ...at(9, 0, 3, 1),
        data: { source: 'uptime' },
        props: {
          label: 'Uptime, 30 days',
          format: 'percent',
          previous: 'previous',
          spark: 'spark',
          note: 'note',
          good: 'high',
        },
      },
      {
        id: 'revenue',
        type: 'line',
        ...at(0, 1, 8, 3),
        data: { source: 'revenue' },
        props: {
          label: 'Revenue by month',
          x: 'month',
          series: [
            { field: 'mrr', label: 'MRR' },
            { field: 'expansion', label: 'Expansion' },
          ],
          yFormat: 'money',
          markers: true,
        },
      },
      {
        id: 'monitors',
        type: 'status',
        ...at(8, 1, 4, 3),
        data: { source: 'monitors' },
        props: {
          label: 'Everything we run',
          value: 'uptime',
          valueFormat: 'percent',
          statusMap: { up: 'ok', degraded: 'warn', down: 'bad', paused: 'off' },
        },
      },
      {
        id: 'activation',
        type: 'bar',
        ...at(0, 4, 6, 3),
        data: { source: 'signups' },
        props: {
          label: 'Signups and activations',
          x: 'day',
          series: [
            { field: 'signups', label: 'Signups' },
            { field: 'activated', label: 'Activated' },
          ],
          stacked: false,
        },
      },
      {
        id: 'incidents',
        type: 'list',
        ...at(6, 4, 6, 3),
        data: { source: 'incidents' },
        props: {
          label: 'Incidents',
          title: 'title',
          meta: 'severity',
          status: 'state',
          statusMap: { monitoring: 'warn', resolved: 'ok', investigating: 'bad' },
          time: 'time',
        },
      },
      {
        id: 'deploys',
        type: 'table',
        ...at(0, 7, 8, 3),
        data: { source: 'deploys' },
        props: {
          label: 'Deploys across apps',
          columns: [
            { field: 'title', label: 'Change' },
            { field: 'app', label: 'App' },
            { field: 'state', label: 'State', status: true },
            { field: 'author', label: 'By' },
          ],
          statusMap: { ready: 'ok', building: 'run', failed: 'bad' },
          limit: 6,
        },
      },
      {
        id: 'ci-minutes',
        type: 'progress',
        ...at(8, 7, 4, 3),
        data: { source: 'ci-quota' },
        props: {
          label: 'CI minutes this month',
          value: 'value',
          maxField: 'max',
          unit: 'minutes',
          note: 'note',
        },
      },
    ],
  };
}

function checked(spec: Spec): Spec {
  const parsed = DashboardSpecSchema.safeParse(spec);
  if (!parsed.success) throw new Error(`Dashboard ${String(spec.id)} isn't valid: ${parsed.error.message}`);
  return spec;
}

// ---------- engine helpers ----------

type Api = DaemonClient['api'];

async function waitFor<T>(
  what: string,
  check: () => Promise<T | undefined | null | false>,
  ms = 120_000,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

interface SpaceRow {
  id: string;
  title: string;
  status: string;
  worktreePath: string | null;
  branch: string;
}

async function spaceReady(api: Api, id: string): Promise<SpaceRow> {
  return waitFor(`space ${id}`, async () => {
    const all = (await api.spaces.list.query({})) as unknown as SpaceRow[];
    const s = all.find((x) => x.id === id);
    return s?.worktreePath && existsSync(s.worktreePath) && !['new', 'setting_up'].includes(s.status)
      ? s
      : null;
  });
}

const step = (text: string) => console.log(`• ${text}`);

// ---------- main ----------

async function main() {
  if (existsSync(path.join(folder, MARK)) || existsSync(home)) {
    if (!reset) {
      console.error(
        `${folder} already has a demo (or ${home} exists). Run again with --reset to start over.`,
      );
      process.exit(1);
    }
    step('Stopping the demo engine and removing the old demo');
    await stopDaemon(struktPaths(home), 30_000).catch(() => false);
    rmSync(path.join(folder, 'code'), { recursive: true, force: true });
    rmSync(path.join(folder, 'remotes'), { recursive: true, force: true });
    rmSync(path.join(folder, '.seed'), { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, MARK), `Strukt demo, seeded ${new Date().toISOString()}\n`);
  const now = Date.now();

  step('Making the repos with their history');
  const harbor = path.join(folder, 'code', 'harbor');
  const docs = path.join(folder, 'code', 'harbor-docs');
  for (const repo of [harbor, docs]) {
    mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q', '-b', 'main']);
  }
  for (const c of harborHistory()) commit(harbor, c, now);
  for (const c of docsHistory()) commit(docs, c, now);

  // The MCP server the dashboards read, beside the repos, and its project config in the repos.
  const mcp = path.join(folder, 'harbor-ops.mjs');
  copyFileSync(MCP_SOURCE, mcp);
  const server = (key: string) => ({
    version: 1,
    servers: { [key]: { command: process.execPath, args: [mcp] } },
  });
  commit(
    harbor,
    {
      who: 'maya',
      hoursAgo: 10,
      message: 'chore: production dashboard for the team',
      files: {
        '.strukt/mcp.json': JSON.stringify(server('harbor-ops'), null, 2),
        '.strukt/dashboards/production.json': JSON.stringify(
          checked(productionDashboard('harbor-ops')),
          null,
          2,
        ),
      },
    },
    now,
  );
  commit(
    docs,
    {
      who: 'maya',
      hoursAgo: 9,
      message: 'chore: docs dashboard',
      files: {
        '.strukt/mcp.json': JSON.stringify(server('docs-ops'), null, 2),
        '.strukt/dashboards/docs-site.json': JSON.stringify(checked(docsDashboard('docs-ops')), null, 2),
      },
    },
    now,
  );

  // A staging branch a little behind main, as a long-lived environment.
  git(harbor, ['branch', 'staging', 'HEAD~2']);
  describeRepo(
    publish(harbor, DEMO_OWNER, 'harbor', ['staging']),
    'Prospects, a pipeline board and a public waitlist',
  );
  describeRepo(publish(docs, DEMO_OWNER, 'harbor-docs'), 'The Harbor docs site');

  step('Making a repo that is only on the host, for Add a project to clone');
  const brand = path.join(folder, '.seed', 'harbor-brand');
  mkdirSync(brand, { recursive: true });
  git(brand, ['init', '-q', '-b', 'main']);
  commit(
    brand,
    {
      who: 'tomasz',
      hoursAgo: 30,
      message: 'chore: logo, colors and type for Harbor',
      files: {
        'README.md': '# Harbor brand\n\nThe logo, colors and type the apps and the docs share.',
        'logo.svg': FAVICON('#2f6fed', 'H'),
        'colors.json': JSON.stringify({ primary: '#2f6fed', ink: '#0f172a', paper: '#ffffff' }, null, 2),
      },
    },
    now,
  );
  describeRepo(publish(brand, DEMO_OWNER, 'harbor-brand'), 'Logo, colors and type for every Harbor app');
  rmSync(path.join(folder, '.seed'), { recursive: true, force: true });

  // The engine's demo code host lists and clones the bare repos in remotes/.
  mkdirSync(home, { recursive: true });
  writeFileSync(
    path.join(home, 'demo.json'),
    `${JSON.stringify({ remotes: path.join(folder, 'remotes') }, null, 2)}\n`,
  );

  step('Pushing the PRs waiting for review');
  for (const pr of demoPrs(now).filter((p) => p.author !== 'you')) {
    if (pr.repo.endsWith('/harbor')) {
      const change = PR_CHANGES[pr.number];
      if (change) pushPr(harbor, pr.number, pr.head, change, now);
    } else {
      pushPr(
        docs,
        pr.number,
        pr.head,
        {
          who: 'maya',
          hoursAgo: 9,
          message: 'docs: invite your team',
          files: {
            'src/content/guides/invite.md':
              '---\ntitle: Invite your team\n---\n\nOpen the board, choose **Invite** and enter their work emails. They join with the role you pick: Member or Admin.\n\nSee also [Set up your board](./board.md).',
          },
        },
        now,
      );
    }
  }

  step('Starting the engine in demo mode');
  cli('daemon', 'start');
  const connection = await connectDaemon(struktPaths(home), 15_000);
  if (!connection) throw new Error("The engine didn't answer after starting.");
  const { client } = connection;
  const api = client.api;

  step('Connecting the demo tracker and code host');
  await api.integrations.connect.mutate({ providerId: DEMO_TRACKER_ID, method: 'none' });
  await api.integrations.connect.mutate({ providerId: DEMO_HOST_ID, method: 'none' });

  step('Choosing the demo code folder');
  // Add a project lists what is cloned here and clones into it.
  await api.settings.set.mutate({ key: 'setup.codeFolder', value: path.join(folder, 'code') });

  step('Adding the projects');
  type Added =
    | { id: string; name: string; appPath?: string }[]
    | { projects: { id: string; name: string; appPath?: string }[] };
  const list = (a: Added) => (Array.isArray(a) ? a : a.projects);
  const harborProjects = list(
    (await api.projects.add.mutate({
      repoPath: harbor,
      projects: [
        { appPath: 'apps/web', name: 'web' },
        { appPath: 'apps/api', name: 'api' },
      ],
      environments: [{ name: 'Staging', baseBranch: 'staging' }],
    })) as unknown as Added,
  );
  const docsProjects = list((await api.projects.add.mutate({ repoPath: docs })) as unknown as Added);
  const byName = (n: string) =>
    [...harborProjects, ...docsProjects].find((p) => p.name === n || p.appPath === `apps/${n}`);
  const web = byName('web');
  const apiProject = byName('api');
  const docsProject = docsProjects[0];
  if (!web || !apiProject || !docsProject)
    throw new Error(
      `Projects weren't found as expected: ${JSON.stringify([...harborProjects, ...docsProjects])}`,
    );

  const trackers = (keyPrefixes: string[], matchWords: string[]) => [
    { integrationId: DEMO_TRACKER_ID, keyPrefixes, matchWords },
  ];
  await api.projects.update.mutate({
    projectId: web.id,
    commands: {
      setup: 'echo "pnpm install (skipped in the demo)"',
      run: 'while true; do echo "web ready on http://localhost:$PORT"; sleep 30; done',
      checks: 'echo "lint, typecheck and tests pass"',
    },
    trackers: trackers(
      ['HBR'],
      ['price', 'pricing', 'board', 'prospects list', 'empty state', 'dark mode', 'touch', 'image'],
    ),
  });
  await api.projects.update.mutate({
    projectId: apiProject.id,
    commands: {
      setup: 'echo "pnpm install (skipped in the demo)"',
      run: 'while true; do echo "api listening on $PORT"; sleep 30; done',
      checks: 'echo "lint, typecheck and tests pass"',
    },
    trackers: trackers(
      ['HBR'],
      ['endpoint', 'export', 'email', 'notes', 'search', 'session', 'loads slowly', 'waitlist launch'],
    ),
  });
  await api.projects.update.mutate({
    projectId: docsProject.id,
    commands: { run: 'while true; do echo "docs on http://localhost:$PORT"; sleep 30; done' },
    trackers: trackers(['HBR'], ['docs', 'docs:', 'getting started', 'guide', 'reference']),
  });

  step('Confirming the repo MCP servers and approving the dashboards');
  for (const project of [web, apiProject, docsProject]) {
    const key = project === docsProject ? 'docs-ops' : 'harbor-ops';
    const shown = await waitFor('the repo MCP server', async () =>
      (await api.mcp.forProject.query({ projectId: project.id })).pending.find((p) => p.key === key),
    ).catch(() => null);
    if (shown)
      await api.mcp.confirmFromRepo.mutate({ projectId: project.id, key, hash: shown.hash, confirmed: true });
    const dashboardId = project === docsProject ? 'docs-site' : 'production';
    await api.dashboards.approve.mutate({ projectId: project.id, dashboardId }).catch((e: unknown) => {
      console.warn(`  couldn't approve ${dashboardId} for ${project.name}: ${String(e)}`);
    });
  }

  step('Adding the app-wide MCP server and the Home dashboard');
  await api.mcp.add.mutate({
    displayName: 'Harbor ops',
    id: 'harbor-ops-app',
    config: { transport: 'stdio', command: process.execPath, args: [mcp] },
    confirmed: true,
  });
  mkdirSync(path.join(home, 'dashboards'), { recursive: true });
  writeFileSync(
    path.join(home, 'dashboards', 'harbor-overview.json'),
    JSON.stringify(checked(homeDashboard('harbor-ops-app')), null, 2),
  );
  await api.dashboards.approve.mutate({ projectId: null, dashboardId: 'harbor-overview' });
  await api.setup.finish.mutate();

  step('Reading Work and Code Review from the demo providers');
  await api.work.refresh.mutate({});
  await api.codeReview.sync
    .mutate({})
    .catch((e: unknown) => console.warn(`  code review sync: ${String(e)}`));

  step('Creating spaces');
  const made: Record<string, SpaceRow> = {};
  const create = async (key: string, input: Parameters<Api['spaces']['create']['mutate']>[0]) => {
    const s = (await api.spaces.create.mutate(input)) as unknown as { id: string };
    made[key] = await spaceReady(api, s.id);
    return made[key]!;
  };
  const fromItem = async (key: string, ticket: string, projectId: string) => {
    const got = (await api.work.start.mutate({
      workItemId: `${DEMO_TRACKER_ID}:${ticket}`,
      projectId,
    })) as unknown as {
      spaceId?: string;
      id?: string;
      space?: { id: string };
    };
    const id = got.spaceId ?? got.space?.id ?? got.id;
    if (!id) throw new Error(`Starting ${ticket} gave no space: ${JSON.stringify(got)}`);
    made[key] = await spaceReady(api, id);
    return made[key]!;
  };
  const inSpace = (s: SpaceRow, c: Commit) => commit(s.worktreePath!, c, now);
  const dirty = (s: SpaceRow, files: Record<string, string>) => write(s.worktreePath!, files);
  const notes = (s: SpaceRow, text: string) => write(s.worktreePath!, { '.strukt/local/notes.md': text });

  // 1. Rate limit: commits, a draft PR with a failing check, and a fix in progress.
  const rate = await fromItem('rate', 'HBR-31', apiProject.id);
  inSpace(rate, {
    who: 'you',
    hoursAgo: 5,
    message: 'feat(api): sliding-window rate limits for the waitlist',
    files: {
      'apps/api/src/limits.ts':
        "import Redis from 'ioredis';\n\nconst redis = new Redis(process.env.REDIS_URL!);\n\n/** True when `key` made fewer than `max` calls in the last `windowMs`. */\nexport async function allow(key: string, max: number, windowMs: number): Promise<{ ok: boolean; retryAfter: number }> {\n  const now = Date.now();\n  const k = `rl:${key}`;\n  await redis.zremrangebyscore(k, 0, now - windowMs);\n  const count = await redis.zcard(k);\n  if (count >= max) {\n    const [oldest] = await redis.zrange(k, 0, 0, 'WITHSCORES');\n    return { ok: false, retryAfter: Math.ceil((Number(oldest?.[1] ?? now) + windowMs - now) / 1000) };\n  }\n  await redis.zadd(k, now, `${now}-${Math.random()}`);\n  await redis.pexpire(k, windowMs);\n  return { ok: true, retryAfter: 0 };\n}",
    },
  });
  inSpace(rate, {
    who: 'you',
    hoursAgo: 4,
    message: 'test(api): 429 after the limit',
    files: {
      'apps/api/src/routes/waitlist.test.ts':
        "import { describe, expect, it } from 'vitest';\nimport { post } from '../test-client';\n\ndescribe('POST /waitlist', () => {\n  it('returns 429 after 10 requests a minute from one IP', async () => {\n    for (let i = 0; i < 10; i++) expect((await post('/waitlist', { name: 'A', email: `a${i}@x.co` })).status).toBe(201);\n    const res = await post('/waitlist', { name: 'A', email: 'a11@x.co' });\n    expect(res.status).toBe(429);\n    expect(res.headers.get('retry-after')).toBeTruthy();\n  });\n});",
    },
  });
  await api.prs.open
    .mutate({
      spaceId: rate.id,
      title: 'Rate-limit the waitlist endpoint',
      body: 'Fixes HBR-31.',
      runChecks: true,
    })
    .catch((e: unknown) => console.warn(`  PR for ${rate.title}: ${String(e)}`));
  dirty(rate, {
    'apps/api/src/router.ts': readFileSync(
      path.join(rate.worktreePath!, 'apps/api/src/router.ts'),
      'utf8',
    ).replace(
      "  if (req.method === 'POST' && url.pathname === '/waitlist') return joinWaitlist(req, res);",
      "  if (req.method === 'POST' && url.pathname === '/waitlist') {\n    const ip = req.socket.remoteAddress ?? 'unknown';\n    const limit = await allow(`ip:${ip}`, 10, 60_000);\n    if (!limit.ok) return res.writeHead(429, { 'retry-after': String(limit.retryAfter) }).end();\n    return joinWaitlist(req, res);\n  }",
    ),
  });
  notes(
    rate,
    '# Notes\n\n- Limits: 10/min per IP, 3/day per email (Maya, in HBR-31)\n- Use the sessions Redis, `REDIS_URL`\n- [ ] Move the limiter after the body parser, the first request is counted twice\n- [ ] Friendly message in the web form on 429\n',
  );

  // 2. Yearly price: a PR with changes requested.
  const yearly = await fromItem('yearly', 'HBR-12', web.id);
  inSpace(yearly, {
    who: 'you',
    hoursAgo: 20,
    message: 'fix(web): show yearly prices per month',
    files: {
      'apps/web/src/money.ts':
        "export type Interval = 'month' | 'year';\n\n/** Formats a plan price for the pricing cards; yearly prices are shown per month. */\nexport function formatPrice(cents: number, interval: Interval = 'month', currency = 'USD'): string {\n  const perMonth = interval === 'year' ? cents / 12 : cents;\n  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(perMonth / 100);\n}",
      'apps/web/src/money.test.ts':
        "import { describe, expect, it } from 'vitest';\nimport { formatPrice } from './money';\n\ndescribe('formatPrice', () => {\n  it('shows monthly prices as they are', () => expect(formatPrice(2900)).toBe('$29.00'));\n  it('shows yearly prices per month', () => expect(formatPrice(29000, 'year')).toBe('$24.17'));\n});",
    },
  });
  await api.prs.open
    .mutate({
      spaceId: yearly.id,
      title: 'Show yearly prices per month on the pricing page',
      body: 'Fixes HBR-12.',
      runChecks: true,
    })
    .catch((e: unknown) => console.warn(`  PR for ${yearly.title}: ${String(e)}`));

  // 3. Board filters: an approved PR.
  const filters = await fromItem('filters', 'HBR-21', web.id);
  for (const [s, branch] of [
    [rate, DEMO_BRANCHES.rateLimit],
    [yearly, DEMO_BRANCHES.yearly],
    [filters, DEMO_BRANCHES.boardFilters],
  ] as const)
    if (s.branch !== branch) console.warn(`  ${s.title} is on ${s.branch}, its demo PR expects ${branch}`);
  inSpace(filters, {
    who: 'you',
    hoursAgo: 7,
    message: 'feat(web): keep board filters in the query string',
    files: {
      'apps/web/src/board/useBoardFilters.ts':
        "import { useCallback, useState } from 'react';\n\nexport interface BoardFilters { owner: string | null; stage: string | null; tag: string | null }\n\nconst read = (): BoardFilters => {\n  const q = new URLSearchParams(location.search);\n  return { owner: q.get('owner'), stage: q.get('stage'), tag: q.get('tag') };\n};\n\nexport function useBoardFilters() {\n  const [filters, setFilters] = useState(read);\n  const update = useCallback((next: Partial<BoardFilters>) => {\n    const merged = { ...read(), ...next };\n    const q = new URLSearchParams();\n    for (const [k, v] of Object.entries(merged)) if (v) q.set(k, v);\n    history.replaceState(null, '', q.size ? `?${q}` : location.pathname);\n    setFilters(merged);\n  }, []);\n  return [filters, update] as const;\n}",
    },
  });
  await api.prs.open
    .mutate({
      spaceId: filters.id,
      title: 'Keep board filters in the URL',
      body: 'Fixes HBR-21.',
      runChecks: true,
    })
    .catch((e: unknown) => console.warn(`  PR for ${filters.title}: ${String(e)}`));

  // 4. From a tracker item: the empty state, with work in progress.
  {
    const empty = await fromItem('empty', 'HBR-18', web.id);
    dirty(empty, {
      'apps/web/src/prospects/EmptyProspects.tsx':
        'export function EmptyProspects({ onImport }: { onImport: () => void }) {\n  return (\n    <div className="empty">\n      <img src="/illustrations/prospects.svg" alt="" width={160} />\n      <p>No prospects yet. Import a CSV or add your first one.</p>\n      <button onClick={onImport}>Import prospects</button>\n    </div>\n  );\n}',
    });
  }

  // 5. Docs: a guide in progress, with notes.
  const guide = await fromItem('guide', 'HBR-35', docsProject.id);
  dirty(guide, {
    'src/content/guides/board.md':
      '---\ntitle: Set up your board\n---\n\nThe board shows every deal by stage.\n\n## Add stages\n\nOpen **Board settings** and add the stages your team uses. Lead, Contacted, Demo, Proposal and Won are there to start.\n\n## Filter\n\nFilter by owner, stage or tag. The filters stay in the address, so you can share a filtered board.\n\n<!-- screenshot: board with filters -->\n',
  });
  notes(
    guide,
    '# Notes\n\n- Screenshots at 2x, light theme\n- Wait for HBR-21 (filters in the URL) before writing the sharing part\n',
  );

  // 6. No ticket: a spike in the API.
  const spike = await create('spike', {
    projectId: apiProject.id,
    title: 'Spike: webhook retries with a queue',
    start: 'blank',
    mode: 'editor',
  });
  notes(
    spike,
    '# Spike\n\nToday retries sleep inside the request. Try a jobs table with `run_at` and a worker that polls every 5s.\n\nQuestions\n- Do we need ordering per endpoint?\n- How long to keep failed deliveries?\n',
  );
  dirty(spike, {
    'apps/api/migrations/005_jobs.sql':
      'create table jobs (\n  id bigserial primary key,\n  kind text not null,\n  payload jsonb not null,\n  attempts int not null default 0,\n  run_at timestamptz not null default now()\n);\ncreate index jobs_due on jobs (run_at);',
  });

  // 7. No ticket: pricing page polish, in AI mode with a conversation.
  const polish = await create('polish', {
    projectId: web.id,
    title: 'Pricing page accessibility pass',
    start: 'blank',
    mode: 'ai',
  });

  // 8. Done and archived.
  const typo = await create('typo', {
    projectId: apiProject.id,
    title: 'Typo in the invite email',
    ticket: 'HBR-40',
    start: 'blank',
  });
  await api.spaces.archive.mutate({ spaceId: typo.id }).catch(() => undefined);

  step('Adding briefs to the queue and Todo');
  await api.queue.addItem
    .mutate({
      workItemId: `${DEMO_TRACKER_ID}:HBR-32`,
      projectId: apiProject.id,
      instructions: 'Stream the CSV, admin only. Columns: name, email, company, source, signup date.',
      dependsOn: [{ itemId: rate.id, policy: 'ready_for_review' }],
    })
    .catch((e: unknown) => console.warn(`  HBR-32: ${String(e)}`));
  await api.queue.addItem
    .mutate({
      workItemId: `${DEMO_TRACKER_ID}:HBR-28`,
      projectId: web.id,
      instructions:
        'Show the yearly saving on each card when Yearly is picked. The percentage comes from the plan config.',
      runMode: 'fast',
      dependsOn: [{ itemId: yearly.id, policy: 'merged' }],
    })
    .catch((e: unknown) => console.warn(`  HBR-28: ${String(e)}`));
  await api.queue.addItem
    .mutate({
      workItemId: `${DEMO_TRACKER_ID}:HBR-25`,
      projectId: web.id,
      instructions: 'A PNG of the current board, with the filters applied, for the weekly update.',
      dependsOn: [{ itemId: filters.id, policy: 'merged' }],
    })
    .catch((e: unknown) => console.warn(`  HBR-25: ${String(e)}`));
  await api.queue.addBrief.mutate({
    title: 'Load test the waitlist before launch',
    projectId: apiProject.id,
    instructions:
      'Run the load script at 200 signups a second for 5 minutes against staging. Report p95, errors and what the rate limits did.',
    dependsOn: [{ itemId: rate.id, policy: 'merged' }],
  });
  await api.queue.addBrief.mutate({
    title: 'Move sessions to the Redis cluster',
    projectId: apiProject.id,
    instructions: 'Sessions live in the single Redis today. Move them to the cluster with a dual-write week.',
    saveForLater: true,
  });
  await api.queue.addBrief.mutate({
    title: 'API reference for /prospects',
    projectId: docsProject.id,
    instructions: 'One page per endpoint with a curl example and the response.',
    saveForLater: true,
  });

  step('Today');
  // Today on, with the demo's calendar (answered in memory by the engine in demo mode).
  await api.features.set
    .mutate({ id: 'today', on: true })
    .catch((e: unknown) => console.warn(`  today: ${String(e)}`));
  await api.calendar.add
    .mutate({ name: 'Work', address: 'https://calendar.demo.test/harbor/basic.ics' })
    .catch((e: unknown) => console.warn(`  calendar: ${String(e)}`));
  await api.calendar.sync.mutate().catch((e: unknown) => console.warn(`  calendar sync: ${String(e)}`));

  step('Talking to the agents');
  const say = async (spaceId: string, text: string) =>
    api.ai.send.mutate({ spaceId, text }).catch((e: unknown) => console.warn(`  message: ${String(e)}`));
  await say(rate.id, 'Add the rate limits from HBR-31 to POST /waitlist, with tests.');
  await say(
    polish.id,
    'Check the pricing page for accessibility: the interval toggle, contrast and the plan cards. Fix what you find.',
  );
  await say(yearly.id, 'Lena asked to round to two decimals in money.ts, see her comment on the PR.');
  await api.home.send
    .mutate({ text: 'What needs me today?' })
    .catch((e: unknown) => console.warn(`  home: ${String(e)}`));
  // Let the scripted answers finish before leaving.
  await new Promise((r) => setTimeout(r, 8000));

  await client.close().catch(() => undefined);
  console.log(`
Done. ${Object.keys(made).length} spaces, 3 projects, Work and Code Review filled, 3 dashboards.

Open it:
  STRUKT_HOME=${home} STRUKT_DEMO=1 pnpm dev

The engine is running in demo mode now. If the app starts its own, stop this one first:
  STRUKT_HOME=${home} pnpm strukt daemon stop
`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  process.exit(1);
});
