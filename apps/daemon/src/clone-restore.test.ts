/**
 * Clone and restore, across two isolated Strukt homes, each with its own
 * daemon, database and in-memory secrets. User A connects a Resend-shaped server to a project,
 * builds a dashboard with the builder, changes it, commits `.strukt/` in a real git repo and
 * pushes to a bare remote. User B clones it into another home: the dashboard is there with its
 * widgets, says which server it needs ("Connect Resend to view this dashboard."), and loads
 * B's own rows once B adds the server from the repo and confirms the calls. Variants: another
 * account, the server already added under another name, an older server version. After each,
 * the repo and its history hold no secret and no fetched row.
 */
import { createDaemonClient } from '@strukt/api';
import { fakeToolsServer, memoryConnector } from '@strukt/provider-mcp/testing';
import { memorySecretStore } from '@strukt/providers';
import { createLogger } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  const dir = mkdtempSync(join(tmpdir(), `strukt-clone-${name}-`));
  dirs.push(dir);
  return dir;
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  });

const KEY_A = 're_AAAAaaaaAAAAaaaaAAAA1111';
const KEY_B = 're_BBBBbbbbBBBBbbbbBBBB2222';

/** A Resend-shaped server for one account: daily counts and the latest emails. */
function resend(account: string, opts: { old?: boolean } = {}) {
  const calls: string[] = [];
  const factory = fakeToolsServer([
    ...(opts.old
      ? []
      : [
          {
            name: 'get-email-metrics',
            annotations: { readOnlyHint: true },
            answer: () => {
              calls.push('get-email-metrics');
              const sent = account === 'a' ? 100 : 7;
              return JSON.stringify({
                object: 'list',
                data: [
                  { date: '2026-11-06', sent, delivered: sent - 2, failed: 2 },
                  { date: '2026-11-07', sent, delivered: sent - 1, failed: 1 },
                ],
              });
            },
          },
        ]),
    {
      name: 'list-emails',
      annotations: { readOnlyHint: true },
      answer: () => {
        calls.push('list-emails');
        return JSON.stringify({
          object: 'list',
          data: [{ id: `${account}-1`, to: `${account}@example.com`, last_event: 'delivered' }],
        });
      },
    },
    { name: 'send-email', annotations: { readOnlyHint: false }, answer: () => 'sent' },
  ]);
  return { factory, calls };
}

async function start(home: string, servers: Record<string, ReturnType<typeof resend>['factory']>) {
  const connector = memoryConnector(servers);
  const started = await runDaemon({
    home,
    log,
    secrets: memorySecretStore(),
    agentSandbox: false,
    governor: false,
    mcpConnector: connector,
  });
  if (started.status !== 'running') throw new Error('expected a fresh daemon');
  daemon = started;
  const app = createDaemonClient({ socketPath: started.info.socket, token: started.info.token });
  return { app, connector, daemon: started };
}

const METRICS = {
  server: 'resend',
  tool: 'get-email-metrics',
  args: { since: '{{now-var.range}}' },
  read: { from: 'text-json', path: '$.data[*]' },
};
const SPEC = {
  version: 1,
  id: 'email-health',
  title: 'Email health',
  vars: { range: '7d' },
  controls: [{ kind: 'range', var: 'range', options: ['24h', '7d', '30d'] }],
  sources: { metrics: METRICS },
  widgets: [
    {
      id: 'sent',
      type: 'stat',
      x: 0,
      y: 0,
      w: 4,
      h: 1,
      data: { source: 'metrics', reduce: { op: 'sum', field: 'sent' } },
      props: { label: 'Sent' },
    },
    {
      id: 'failed',
      type: 'stat',
      x: 4,
      y: 0,
      w: 4,
      h: 1,
      data: { source: 'metrics', reduce: { op: 'sum', field: 'failed' } },
      props: { label: 'Failed' },
    },
  ],
};

/** User A's side: steps 1 to 5. Returns the bare remote. */
async function userA() {
  const remote = temp('remote');
  git(remote, 'init', '-q', '--bare', '-b', 'main');
  const repo = temp('repo-a');
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), '# Mail app\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', remote);

  const a = resend('a');
  const { app, connector } = await start(temp('home-a'), { 'resend-mcp': a.factory });
  const [project] = await app.api.projects.add.mutate({
    repoPath: repo,
    projects: [{ appPath: '.', name: 'mail', commands: { setup: '', run: '' } }],
  });
  const projectId = project!.id;
  // 1. A connects Resend for the project: the definition goes to .strukt/mcp.json, the key to secrets.
  await app.api.mcp.add.mutate({
    displayName: 'Resend',
    id: 'resend',
    config: { transport: 'stdio', command: 'npx', args: ['-y', 'resend-mcp'], secretEnv: ['RESEND_API_KEY'] },
    secrets: { RESEND_API_KEY: KEY_A },
    confirmed: true,
    projectId,
  });
  expect(connector.targets.at(-1)).toMatchObject({ env: { RESEND_API_KEY: KEY_A } });
  // 2. A builds a dashboard through the builder: checked and sampled, then saved and confirmed.
  const plan = await app.api.dashboardBuilder.preview.query({ projectId, spec: SPEC });
  expect(plan.results.sent!.rows[0]).toMatchObject({ value: 200 });
  const built = await app.api.dashboardBuilder.build.mutate({ projectId, spec: SPEC });
  expect(built).toMatchObject({ dashboardId: 'email-health', approved: ['metrics'] });
  // 3. A customizes it: a widget of the latest emails and a 30-day default, and A's own range.
  await app.api.dashboardBuilder.change.mutate({
    projectId,
    dashboardId: 'email-health',
    vars: { range: '30d' },
    sources: {
      emails: { server: 'resend', tool: 'list-emails', read: { from: 'text-json', path: '$.data[*]' } },
    },
    add: [
      {
        id: 'latest',
        type: 'list',
        x: 8,
        y: 0,
        w: 4,
        h: 2,
        data: { source: 'emails' },
        props: { label: 'Latest emails', title: 'id', status: 'last_event' },
      },
    ],
  });
  await app.api.dashboards.setView.mutate({ projectId, dashboardId: 'email-health', vars: { range: '24h' } });
  const seen = await app.api.dashboards.refresh.mutate({ projectId, dashboardId: 'email-health' });
  expect(seen.results.sent!.rows[0]).toMatchObject({ value: 200 });
  // 4 and 5. A commits .strukt/ and pushes.
  git(repo, 'add', '.strukt');
  git(repo, 'commit', '-q', '-m', 'Add the email dashboard');
  git(repo, 'push', '-q', 'origin', 'main');
  await app.close();
  await daemon!.stop('asked');
  daemon = undefined;
  return { remote, repo };
}

/** No secret and no fetched row in a repo's files or its history. */
function expectClean(repo: string) {
  const files = git(repo, 'ls-files').trim().split('\n');
  const history = git(repo, 'log', '-p', '--all');
  const text = files.map((f) => readFileSync(join(repo, f), 'utf8')).join('\n') + history;
  for (const secret of [KEY_A, KEY_B]) expect(text).not.toContain(secret);
  expect(text).not.toMatch(/re_[A-Za-z0-9]{16,}/);
  // Rows stay in each home's database: no account's data in the repo.
  expect(text).not.toMatch(/a-1|b-1|a@example\.com|b@example\.com/);
  // The viewer's own range is not in the repo either; the default is.
  const spec = JSON.parse(readFileSync(join(repo, '.strukt', 'dashboards', 'email-health.json'), 'utf8'));
  expect(spec.vars).toEqual({ range: '30d' });
  // No second config folder.
  expect(readdirSync(repo).filter((n) => n.startsWith('.') && n !== '.git')).toEqual(['.strukt']);
}

/** User B: clone and open the project in another home. */
async function userB(remote: string, servers: Record<string, ReturnType<typeof resend>['factory']>) {
  const clone = join(temp('repo-b'), 'mail');
  git(join(clone, '..'), 'clone', '-q', remote, clone);
  const b = await start(temp('home-b'), servers);
  const [project] = await b.app.api.projects.add.mutate({
    repoPath: clone,
    projects: [{ appPath: '.', name: 'mail', commands: { setup: '', run: '' } }],
  });
  return { ...b, clone, projectId: project!.id };
}

describe('clone and restore across two homes', () => {
  it('B sees the dashboard without Resend, is told what to connect, and loads its own rows after setup', async () => {
    const { remote, repo } = await userA();
    expectClean(repo);
    const b = resend('b');
    const { app, clone, projectId, connector } = await userB(remote, { 'resend-mcp': b.factory });
    // 3 and 4. Strukt reads .strukt/: the dashboard lists, with its widgets in place.
    const list = await app.api.dashboards.list.query({ projectId });
    expect(list).toMatchObject([
      {
        id: 'email-health',
        title: 'Email health',
        widgetCount: 3,
        needsServers: [{ id: 'resend', displayName: 'Resend' }],
      },
    ]);
    // 5 and 6. The missing source is found and the message names the fix.
    let view = await app.api.dashboards.get.query({ projectId, dashboardId: 'email-health' });
    expect(view.spec!.widgets.map((w) => w.id)).toEqual(['sent', 'failed', 'latest']);
    expect(view.sources.map((s) => s.state)).toEqual(['needs_server', 'needs_server']);
    for (const id of ['sent', 'failed', 'latest'])
      expect(view.results[id]).toMatchObject({
        rows: [],
        error: 'Connect Resend to view this dashboard.',
        problem: { kind: 'not_connected', fix: 'connect' },
      });
    // B gets the defaults, not A's own range.
    expect(view.controls.map((c) => c.value)).toEqual(['30d']);
    expect(b.calls).toEqual([]);
    // 7. B starts the connection: Review and add takes the repo's entry, with B's own key.
    const { pending } = await app.api.mcp.forProject.query({ projectId });
    expect(pending.map((p) => [p.key, p.displayName, p.secrets])).toEqual([
      ['resend', 'Resend', ['RESEND_API_KEY']],
    ]);
    await app.api.mcp.confirmFromRepo.mutate({
      projectId,
      key: 'resend',
      hash: pending[0]!.hash,
      secrets: { RESEND_API_KEY: KEY_B },
      confirmed: true,
    });
    expect(connector.targets.at(-1)).toMatchObject({ env: { RESEND_API_KEY: KEY_B } });
    // Approvals stay per Mac: the dashboard waits for B's confirm, then loads B's rows.
    view = await app.api.dashboards.get.query({ projectId, dashboardId: 'email-health' });
    expect(view.needsServers).toEqual([]);
    expect(view.needsApproval).toBe(2);
    await app.api.dashboards.approve.mutate({ projectId, dashboardId: 'email-health' });
    view = await app.api.dashboards.refresh.mutate({ projectId, dashboardId: 'email-health' });
    // 8. Data loads: B's account, not A's.
    expect(view.results.sent!.rows[0]).toMatchObject({ value: 14 });
    expect(view.results.latest!.rows.map((r) => r.id)).toEqual(['b-1']);
    expect(view.sources.map((s) => s.state)).toEqual(['ok', 'ok']);
    expectClean(clone);
    await app.close();
  });

  it('B already has Resend under another name: the dashboard still asks for its own, and loads after', async () => {
    const { remote } = await userA();
    const b = resend('b');
    const { app, clone, projectId } = await userB(remote, { 'resend-mcp': b.factory });
    await app.api.mcp.add.mutate({
      displayName: 'Resend',
      id: 'mail',
      config: {
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'resend-mcp'],
        secretEnv: ['RESEND_API_KEY'],
      },
      secrets: { RESEND_API_KEY: KEY_B },
      confirmed: true,
    });
    const before = await app.api.dashboards.get.query({ projectId, dashboardId: 'email-health' });
    expect(before.needsServers).toEqual([{ id: 'resend', displayName: 'Resend' }]);
    expect(before.results.sent!.error).toBe('Connect Resend to view this dashboard.');
    const { pending } = await app.api.mcp.forProject.query({ projectId });
    await app.api.mcp.confirmFromRepo.mutate({
      projectId,
      key: 'resend',
      hash: pending[0]!.hash,
      secrets: { RESEND_API_KEY: KEY_B },
      confirmed: true,
    });
    await app.api.dashboards.approve.mutate({ projectId, dashboardId: 'email-health' });
    const view = await app.api.dashboards.refresh.mutate({ projectId, dashboardId: 'email-health' });
    expect(view.results.sent!.rows[0]).toMatchObject({ value: 14 });
    expectClean(clone);
    await app.close();
  });

  it('B runs an older server version without a tool: the dashboard stays, and that source says why', async () => {
    const { remote } = await userA();
    const old = resend('b', { old: true });
    const { app, clone, projectId } = await userB(remote, { 'resend-mcp': old.factory });
    const { pending } = await app.api.mcp.forProject.query({ projectId });
    await app.api.mcp.confirmFromRepo.mutate({
      projectId,
      key: 'resend',
      hash: pending[0]!.hash,
      secrets: { RESEND_API_KEY: KEY_B },
      confirmed: true,
    });
    const approved = await app.api.dashboards.approve.mutate({ projectId, dashboardId: 'email-health' });
    expect(approved.approved).toEqual(['emails']);
    expect(approved.refused.map((r) => r.source)).toEqual(['metrics']);
    const view = await app.api.dashboards.refresh.mutate({ projectId, dashboardId: 'email-health' });
    expect(view.spec!.widgets).toHaveLength(3);
    expect(view.results.latest!.rows.map((r) => r.id)).toEqual(['b-1']);
    expect(view.results.sent).toMatchObject({
      rows: [],
      error: 'Resend doesn’t have this tool on this Mac. It may be another version.',
      problem: { kind: 'refused', fix: 'change' },
    });
    expect(old.calls).toEqual(['list-emails']);
    expectClean(clone);
    // The app's own dashboards never land in a repo.
    expect(existsSync(join(clone, '.strukt', 'dashboards'))).toBe(true);
    expect(readdirSync(join(clone, '.strukt', 'dashboards'))).toEqual(['email-health.json']);
    await app.close();
  });
});
