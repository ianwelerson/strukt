/**
 * API sources in a shared dashboard (ADR 0028, brief 6.3, 7.6 and 10.3): user A connects a
 * Resend-shaped MCP server and an Analytics API source for a project, builds one dashboard that
 * merges and joins both through the builder, commits `.strukt/` in a real git repo and pushes to
 * a bare remote. User B clones it into another home: the dashboard is there, says
 * "Connect Analytics to view this dashboard." for the API source, and loads B's own rows once B
 * confirms both from the repo with B's own keys. The repo and its history hold no key and no row.
 * Two isolated homes, in-memory secrets, a fake API behind the real guard.
 */
import { createDaemonClient } from '@strukt/api';
import { fakeApi, fakeResolver, fakeToolsServer, memoryConnector } from '@strukt/provider-mcp/testing';
import { memorySecretStore } from '@strukt/providers';
import { createLogger } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDaemon, type RunningDaemon } from './daemon';

const log = createLogger({ level: 'silent' });
const dirs: string[] = [];
let daemon: RunningDaemon | undefined;

afterEach(async () => {
  await daemon?.stop('asked');
  daemon = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `strukt-api-clone-${name}-`));
  dirs.push(dir);
  return dir;
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  });

const RESEND_A = 're_AAAAaaaaAAAAaaaaAAAA1111';
const RESEND_B = 're_BBBBbbbbBBBBbbbbBBBB2222';
const API_A = 'an_live_AAAA1111aaaa2222';
const API_B = 'an_live_BBBB3333bbbb4444';
const WORKSPACE_A = 'ws_secret_A_998877';
const WORKSPACE_B = 'ws_secret_B_665544';

const resend = () =>
  fakeToolsServer([
    {
      name: 'get-email-metrics',
      annotations: { readOnlyHint: true },
      answer: () =>
        JSON.stringify({
          data: [
            { date: '2026-11-06', sent: 100, failed: 2 },
            { date: '2026-11-07', sent: 80, failed: 1 },
          ],
        }),
    },
  ]);

/** The Analytics API: each account's own visits, and only with its own two keys. */
function analytics() {
  const accounts: Record<string, number> = {
    [`Bearer ${API_A}|${WORKSPACE_A}`]: 1000,
    [`Bearer ${API_B}|${WORKSPACE_B}`]: 10,
  };
  return fakeApi({
    '/v1/daily': (req) => {
      const scale = accounts[`${req.headers.Authorization}|${req.headers['X-Workspace-Key']}`];
      if (!scale) return { status: 401, body: { error: `unknown key ${req.headers.Authorization}` } };
      return {
        body: {
          data: {
            days: [
              { date: '2026-11-06', visits: 3 * scale, since: req.url.searchParams.get('since') },
              { date: '2026-11-07', visits: 2 * scale, since: req.url.searchParams.get('since') },
            ],
          },
        },
      };
    },
  });
}

async function start(home: string, api: ReturnType<typeof fakeApi>) {
  const connector = memoryConnector({ 'resend-mcp': resend() });
  const started = await runDaemon({
    home,
    log,
    secrets: memorySecretStore(),
    agentSandbox: false,
    governor: false,
    mcpConnector: connector,
    mcpApi: { resolve: fakeResolver({ 'api.example.com': '93.184.216.34' }), send: api.send },
  });
  if (started.status !== 'running') throw new Error('expected a fresh daemon');
  daemon = started;
  return createDaemonClient({ socketPath: started.info.socket, token: started.info.token });
}

const SPEC = {
  version: 1,
  id: 'growth',
  title: 'Growth',
  vars: { range: '7d' },
  controls: [{ kind: 'range', var: 'range', options: ['24h', '7d', '30d'] }],
  sources: {
    email: {
      server: 'resend',
      tool: 'get-email-metrics',
      read: { from: 'text-json', path: '$.data[*]' },
    },
    traffic: {
      server: 'analytics',
      tool: 'fetch',
      args: { query: { since: '{{now-var.range}}' } },
      read: { from: 'structured', path: '$.data.days' },
    },
  },
  widgets: [
    {
      id: 'visits',
      type: 'stat',
      x: 0,
      y: 0,
      w: 4,
      h: 1,
      data: { source: 'traffic', reduce: { op: 'sum', field: 'visits' } },
      props: { label: 'Visits' },
    },
    {
      id: 'both',
      type: 'timeline',
      x: 4,
      y: 0,
      w: 8,
      h: 2,
      data: {
        merge: [
          { source: 'email', time: 'date' },
          { source: 'traffic', time: 'date' },
        ],
      },
      props: {
        label: 'Email and traffic',
        time: 'date',
        title: 'date',
        kinds: [
          { value: 'email', label: 'Email' },
          { value: 'traffic', label: 'Traffic' },
        ],
      },
    },
    {
      id: 'per-day',
      type: 'table',
      x: 0,
      y: 2,
      w: 12,
      h: 2,
      data: { source: 'email', join: { source: 'traffic', on: 'date' } },
      props: {
        label: 'Sent and visits per day',
        columns: [
          { field: 'date', label: 'Day' },
          { field: 'sent', label: 'Sent' },
          { field: 'visits', label: 'Visits' },
        ],
      },
    },
  ],
};

const ANALYTICS = {
  transport: 'api' as const,
  url: 'https://api.example.com/v1/daily',
  auth: { type: 'bearer' as const },
  secretHeaders: ['X-Workspace-Key'],
  refresh: '15m',
};

function expectClean(repo: string) {
  const files = git(repo, 'ls-files').trim().split('\n');
  const text =
    files.map((f) => readFileSync(join(repo, f), 'utf8')).join('\n') + git(repo, 'log', '-p', '--all');
  for (const secret of [RESEND_A, RESEND_B, API_A, API_B, WORKSPACE_A, WORKSPACE_B])
    expect(text).not.toContain(secret);
  // No fetched row: no visit counts in the repo.
  expect(text).not.toMatch(/"visits":\s*\d/);
  expect(readdirSync(repo).filter((n) => n.startsWith('.') && n !== '.git')).toEqual(['.strukt']);
}

describe('an API source in a shared dashboard', () => {
  it('merges and joins with an MCP source, survives a clone, and loads B’s own rows', async () => {
    // User A.
    const remote = temp('remote');
    git(remote, 'init', '-q', '--bare', '-b', 'main');
    const repo = temp('repo-a');
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'README.md'), '# Shop\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    git(repo, 'remote', 'add', 'origin', remote);
    const apiA = analytics();
    let app = await start(temp('home-a'), apiA);
    const [project] = await app.api.projects.add.mutate({
      repoPath: repo,
      projects: [{ appPath: '.', name: 'shop', commands: { setup: '', run: '' } }],
    });
    let projectId = project!.id;
    await app.api.mcp.add.mutate({
      displayName: 'Resend',
      id: 'resend',
      config: {
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'resend-mcp'],
        secretEnv: ['RESEND_API_KEY'],
      },
      secrets: { RESEND_API_KEY: RESEND_A },
      confirmed: true,
      projectId,
    });
    const added = await app.api.mcp.add.mutate({
      displayName: 'Analytics',
      id: 'analytics',
      config: ANALYTICS,
      secrets: { Authorization: API_A, 'X-Workspace-Key': WORKSPACE_A },
      confirmed: true,
      projectId,
    });
    expect(added).toMatchObject({ transport: 'api', status: 'connected', scope: 'project' });
    // Discovery: where the rows are, and their fields, from one sample.
    const found = await app.api.mcp.discover.query({ id: 'analytics', projectId });
    expect(found).toMatchObject({ rowsAt: '$.data.days', total: 2, nothing: null });
    expect(found.metrics).toContain('visits');
    // The builder samples both, and the plan draws merged and joined rows.
    const plan = await app.api.dashboardBuilder.preview.query({ projectId, spec: SPEC });
    expect(plan.results.visits!.rows[0]).toMatchObject({ value: 5000 });
    expect(plan.results.both!.rows.map((r) => r._source).sort()).toEqual([
      'email',
      'email',
      'traffic',
      'traffic',
    ]);
    expect(plan.results['per-day']!.rows).toEqual(
      expect.arrayContaining([expect.objectContaining({ date: '2026-11-06', sent: 100, visits: 3000 })]),
    );
    // What the builder's agent reads: fields and rows, never a key.
    const sample = await app.api.dashboardBuilder.sample.query({
      projectId,
      source: SPEC.sources.traffic,
      vars: SPEC.vars,
    });
    expect(sample.fields.map((f) => f.path)).toEqual(expect.arrayContaining(['date', 'visits']));
    const tools = await app.api.mcp.tools.query({ id: 'analytics' });
    const listed = await app.api.mcp.forProject.query({ projectId });
    for (const seen of [plan, sample, found, tools, listed])
      for (const key of [API_A, WORKSPACE_A]) expect(JSON.stringify(seen)).not.toContain(key);
    const built = await app.api.dashboardBuilder.build.mutate({ projectId, spec: SPEC });
    expect(built.approved.sort()).toEqual(['email', 'traffic']);
    const seen = await app.api.dashboards.refresh.mutate({ projectId, dashboardId: 'growth' });
    expect(seen.results.visits!.rows[0]).toMatchObject({ value: 5000 });
    // The range var reached the API as a plain query value.
    expect(apiA.requests.at(-1)!.url.searchParams.get('since')).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    git(repo, 'add', '.strukt');
    git(repo, 'commit', '-q', '-m', 'Add the growth dashboard');
    git(repo, 'push', '-q', 'origin', 'main');
    // The repo names the API source's secrets, never their values.
    const mcpJson = JSON.parse(readFileSync(join(repo, '.strukt', 'mcp.json'), 'utf8'));
    expect(mcpJson.servers.analytics).toMatchObject({
      title: 'Analytics',
      api: {
        url: ANALYTICS.url,
        auth: { type: 'bearer' },
        headers: { 'X-Workspace-Key': { secret: true } },
        refresh: '15m',
      },
    });
    expectClean(repo);
    await app.close();
    await daemon!.stop('asked');
    daemon = undefined;

    // User B.
    const clone = join(temp('repo-b'), 'shop');
    git(join(clone, '..'), 'clone', '-q', remote, clone);
    const apiB = analytics();
    app = await start(temp('home-b'), apiB);
    const [projectB] = await app.api.projects.add.mutate({
      repoPath: clone,
      projects: [{ appPath: '.', name: 'shop', commands: { setup: '', run: '' } }],
    });
    projectId = projectB!.id;
    let view = await app.api.dashboards.get.query({ projectId, dashboardId: 'growth' });
    expect(view.spec!.widgets.map((w) => w.id)).toEqual(['visits', 'both', 'per-day']);
    expect(view.needsServers.map((s) => s.displayName).sort()).toEqual(['Analytics', 'Resend']);
    expect(view.results.visits).toMatchObject({
      rows: [],
      error: 'Connect Analytics to view this dashboard.',
      problem: { kind: 'not_connected', fix: 'connect', fixLabel: 'Connect Analytics' },
    });
    expect(apiB.requests).toHaveLength(0);
    const { pending } = await app.api.mcp.forProject.query({ projectId });
    expect(pending.map((p) => [p.key, p.preview.transport, p.secrets]).sort()).toEqual([
      ['analytics', 'api', ['Authorization', 'X-Workspace-Key']],
      ['resend', 'stdio', ['RESEND_API_KEY']],
    ]);
    for (const p of pending)
      await app.api.mcp.confirmFromRepo.mutate({
        projectId,
        key: p.key,
        hash: p.hash,
        secrets:
          p.key === 'resend'
            ? { RESEND_API_KEY: RESEND_B }
            : { Authorization: API_B, 'X-Workspace-Key': WORKSPACE_B },
        confirmed: true,
      });
    view = await app.api.dashboards.get.query({ projectId, dashboardId: 'growth' });
    expect(view.needsServers).toEqual([]);
    expect(view.needsApproval).toBe(2);
    await app.api.dashboards.approve.mutate({ projectId, dashboardId: 'growth' });
    view = await app.api.dashboards.refresh.mutate({ projectId, dashboardId: 'growth' });
    expect(view.results.visits!.rows[0]).toMatchObject({ value: 50 });
    expect(view.sources.map((s) => s.state)).toEqual(['ok', 'ok']);
    // B's requests carried B's keys only.
    expect(apiB.requests.every((r) => r.headers.Authorization === `Bearer ${API_B}`)).toBe(true);
    expectClean(clone);
    await app.close();
  });
});
