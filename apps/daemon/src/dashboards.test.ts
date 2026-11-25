import { createDaemonClient } from '@strukt/api';
import { fakeToolsServer, memoryConnector } from '@strukt/provider-mcp/testing';
import { memorySecretStore } from '@strukt/providers';
import { createLogger } from '@strukt/shared';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-dmn-dash-'));
  dirs.push(dir);
  return dir;
};

/** A deploys server: one read-only list, one tool that changes things. */
function deploysServer(calls: string[]) {
  return fakeToolsServer([
    {
      name: 'list_deployments',
      annotations: { readOnlyHint: true },
      answer: ({ since }) => {
        calls.push(`list_deployments ${String(since).slice(0, 4)}`);
        return JSON.stringify({
          deployments: [
            { id: 'd1', state: 'READY', url: 'https://example.com/d/d1' },
            { id: 'd2', state: 'ERROR', url: 'https://example.com/d/d2' },
          ],
        });
      },
    },
    {
      name: 'redeploy',
      annotations: { readOnlyHint: false },
      answer: () => {
        calls.push('redeploy');
        return 'ok';
      },
    },
  ]);
}

describe('dashboards in the daemon', () => {
  it('refreshes an app dashboard with confirmed read-only calls and never calls the rest', async () => {
    const home = temp();
    const calls: string[] = [];
    const started = await runDaemon({
      home,
      log,
      secrets: memorySecretStore(),
      agentSandbox: false,
      governor: false,
      mcpConnector: memoryConnector({ 'deploys-mcp': deploysServer(calls) }),
    });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    await app.api.mcp.add.mutate({
      displayName: 'Deploys',
      id: 'deploys',
      config: { transport: 'stdio', command: 'npx', args: ['-y', 'deploys-mcp'] },
      confirmed: true,
    });

    mkdirSync(join(home, 'dashboards'), { recursive: true });
    const source = (tool: string) => ({
      server: 'deploys',
      tool,
      args: tool === 'redeploy' ? { id: 'd1' } : { since: '{{now-7d}}' },
      read: { from: 'text-json', path: '$.deployments[*]' },
      link: 'url',
    });
    writeFileSync(
      join(home, 'dashboards', 'deploys.json'),
      JSON.stringify({
        version: 1,
        id: 'deploys',
        title: 'Deploys',
        sources: { web: source('list_deployments'), bad: source('redeploy') },
        widgets: [
          {
            id: 'fails',
            type: 'stat',
            x: 0,
            y: 0,
            w: 3,
            h: 2,
            data: { source: 'web', filter: { state: 'ERROR' }, reduce: 'count' },
            props: { label: 'Failed deploys' },
          },
          {
            id: 'other',
            type: 'list',
            x: 3,
            y: 0,
            w: 9,
            h: 2,
            data: { source: 'bad' },
            props: { label: 'Never', title: 'id' },
          },
        ],
      }),
    );

    expect(await app.api.dashboards.list.query({ projectId: null })).toMatchObject([
      { id: 'deploys', title: 'Deploys', needsApproval: 2 },
    ]);
    const approved = await app.api.dashboards.approve.mutate({ projectId: null, dashboardId: 'deploys' });
    expect(approved.approved).toEqual(['web']);
    // redeploy is marked neither way: it waits for its own allow, and refresh never calls it.
    expect(approved).toMatchObject({ refused: [], waiting: ['bad'] });

    const view = await app.api.dashboards.refresh.mutate({ projectId: null, dashboardId: 'deploys' });
    expect(view.results.fails).toMatchObject({ rows: [{ value: 1 }] });
    expect(view.results.other!.error).toBe(
      'Its tool isn’t marked read-only, so it refreshes only once you allow the call.',
    );
    expect(view.sources.find((x) => x.id === 'bad')!.error).toContain("isn't marked read-only");
    expect(calls).toEqual([`list_deployments ${new Date().getUTCFullYear()}`]);

    // The housekeeping job refreshes on its own: nothing is due yet.
    await daemon.housekeeping.refresh('dashboards');
    expect(calls).toHaveLength(1);
    const got = await app.api.dashboards.get.query({ projectId: null, dashboardId: 'deploys' });
    expect(got.results.fails!.updatedAt).toBeGreaterThan(0);
    // Recorded in Activity as a dashboard call.
    const recorded = await app.api.activity.calls.query({});
    expect(JSON.stringify(recorded)).toContain('list_deployments');
    await app.close();
  });

  it('refreshes a resource source by reading the resource, after you confirm it', async () => {
    const home = temp();
    const reads: string[] = [];
    const started = await runDaemon({
      home,
      log,
      secrets: memorySecretStore(),
      agentSandbox: false,
      governor: false,
      mcpConnector: memoryConnector({
        'status-mcp': fakeToolsServer(
          [],
          [
            {
              uri: 'status://regions',
              mimeType: 'application/json',
              read: () => {
                reads.push('regions');
                return JSON.stringify({
                  regions: [
                    { name: 'eu', state: 'ok' },
                    { name: 'us', state: 'down' },
                  ],
                });
              },
            },
          ],
        ),
      }),
    });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    await app.api.mcp.add.mutate({
      displayName: 'Status',
      id: 'status',
      config: { transport: 'stdio', command: 'npx', args: ['-y', 'status-mcp'] },
      confirmed: true,
    });
    mkdirSync(join(home, 'dashboards'), { recursive: true });
    writeFileSync(
      join(home, 'dashboards', 'status.json'),
      JSON.stringify({
        version: 1,
        id: 'status',
        title: 'Status',
        sources: {
          regions: {
            server: 'status',
            resource: 'status://regions',
            read: { from: 'structured', path: '$.regions[*]' },
          },
        },
        widgets: [
          {
            id: 'down',
            type: 'stat',
            x: 0,
            y: 0,
            w: 3,
            h: 1,
            data: { source: 'regions', filter: { state: 'down' }, reduce: 'count' },
            props: { label: 'Regions down' },
          },
        ],
      }),
    );
    // Not read before you confirm it.
    let view = await app.api.dashboards.refresh.mutate({ projectId: null, dashboardId: 'status' });
    expect(view.sources[0]).toMatchObject({ resource: 'status://regions', state: 'needs_approval' });
    expect(reads).toEqual([]);
    expect(await app.api.dashboards.approve.mutate({ projectId: null, dashboardId: 'status' })).toEqual({
      approved: ['regions'],
      refused: [],
    });
    view = await app.api.dashboards.refresh.mutate({ projectId: null, dashboardId: 'status' });
    expect(view.sources[0]).toMatchObject({ state: 'ok', rows: 2 });
    expect(view.results.down).toMatchObject({ rows: [{ value: 1 }] });
    expect(reads).toEqual(['regions']);
    const recorded = await app.api.activity.calls.query({});
    expect(JSON.stringify(recorded)).toContain('read resource');
    await app.close();
  });

  it("refreshes a Home dashboard through each project's own server and an app-wide one, writing no repo", async () => {
    const home = temp();
    const calls: string[] = [];
    const answering = (who: string) =>
      fakeToolsServer([
        {
          name: 'list_deployments',
          annotations: { readOnlyHint: true },
          answer: () => {
            calls.push(who);
            return JSON.stringify({ deployments: [{ id: `${who}-1`, state: 'ERROR' }] });
          },
        },
      ]);
    const started = await runDaemon({
      home,
      log,
      secrets: memorySecretStore(),
      agentSandbox: false,
      governor: false,
      mcpConnector: memoryConnector({
        'web-deploys-mcp': answering('web'),
        'api-deploys-mcp': answering('api'),
        'tickets-mcp': answering('tickets'),
      }),
    });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });

    // Two repos, each with its own server in .strukt/mcp.json, and one server for the app.
    const repoWith = (name: string) => {
      const root = temp();
      mkdirSync(join(root, '.strukt'), { recursive: true });
      writeFileSync(
        join(root, '.strukt', 'mcp.json'),
        JSON.stringify({
          version: 1,
          servers: { [`deploys-${name}`]: { command: 'npx', args: ['-y', `${name}-deploys-mcp`] } },
        }),
      );
      return { ...daemon!.core.projects.create({ repoPath: root, name }), root };
    };
    const web = repoWith('web');
    const api = repoWith('api');
    // As the window does: confirm the entry it showed, by its hash.
    for (const [projectId, key] of [
      [web.id, 'deploys-web'],
      [api.id, 'deploys-api'],
    ] as const) {
      const shown = (await app.api.mcp.forProject.query({ projectId })).pending.find((p) => p.key === key)!;
      await app.api.mcp.confirmFromRepo.mutate({ projectId, key, hash: shown.hash, confirmed: true });
    }
    await app.api.mcp.add.mutate({
      displayName: 'Tickets',
      id: 'tickets',
      config: { transport: 'stdio', command: 'npx', args: ['-y', 'tickets-mcp'] },
      confirmed: true,
    });

    const source = (server: string, project?: string) => ({
      ...(project ? { project } : {}),
      server,
      tool: 'list_deployments',
      read: { from: 'text-json', path: '$.deployments[*]' },
    });
    const stat = (id: string, x: number, from: string) => ({
      id,
      type: 'stat',
      x,
      y: 0,
      w: 3,
      h: 1,
      data: { source: from, reduce: 'count' },
      props: { label: id },
    });
    await app.api.dashboards.files.save.mutate({
      projectId: null,
      create: true,
      spec: {
        version: 1,
        id: 'prod',
        title: 'Production, all projects',
        sources: {
          web: source('deploys-web', web.id),
          api: source('deploys-api', api.id),
          tickets: source('tickets'),
          // web's server doesn't reach api: refused, never called.
          wrong: source('deploys-web', api.id),
        },
        widgets: [
          stat('web', 0, 'web'),
          stat('api', 3, 'api'),
          stat('tickets', 6, 'tickets'),
          stat('wrong', 9, 'wrong'),
        ],
      },
    });
    expect(existsSync(join(home, 'dashboards', 'prod.json'))).toBe(true);

    const approved = await app.api.dashboards.approve.mutate({ projectId: null, dashboardId: 'prod' });
    expect(approved.approved.sort()).toEqual(['api', 'tickets', 'web']);
    expect(approved.refused).toMatchObject([{ source: 'wrong' }]);
    const view = await app.api.dashboards.refresh.mutate({ projectId: null, dashboardId: 'prod' });
    expect(view.results.web).toMatchObject({ rows: [{ value: 1 }] });
    expect(view.results.api).toMatchObject({ rows: [{ value: 1 }] });
    expect(view.results.tickets).toMatchObject({ rows: [{ value: 1 }] });
    expect(view.results.wrong!.error).toBeTruthy();
    expect(calls.sort()).toEqual(['api', 'tickets', 'web']);
    // Nothing went into either repo but the mcp.json that was there.
    for (const p of [web, api])
      expect(readdirSync(join(p.root, '.strukt')).filter((n) => n !== '.gitignore')).toEqual(['mcp.json']);
    await app.close();
  });

  it("lists a project's dashboards and the servers they read on its page", async () => {
    const home = temp();
    const started = await runDaemon({
      home,
      log,
      secrets: memorySecretStore(),
      agentSandbox: false,
      governor: false,
      mcpConnector: memoryConnector({ 'deploys-mcp': deploysServer([]) }),
    });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    const root = temp();
    mkdirSync(join(root, '.strukt', 'dashboards'), { recursive: true });
    writeFileSync(
      join(root, '.strukt', 'mcp.json'),
      JSON.stringify({ version: 1, servers: { deploys: { command: 'npx', args: ['-y', 'deploys-mcp'] } } }),
    );
    writeFileSync(
      join(root, '.strukt', 'dashboards', 'deploys.json'),
      JSON.stringify({
        version: 1,
        id: 'deploys',
        title: 'Deploys',
        sources: {
          web: {
            server: 'deploys',
            tool: 'list_deployments',
            read: { from: 'text-json', path: '$.deployments[*]' },
          },
        },
        widgets: [
          {
            id: 'n',
            type: 'stat',
            x: 0,
            y: 0,
            w: 3,
            h: 1,
            data: { source: 'web', reduce: 'count' },
            props: { label: 'n' },
          },
        ],
      }),
    );
    const project = daemon.core.projects.create({ repoPath: root, name: 'web' });
    const shown = (await app.api.mcp.forProject.query({ projectId: project.id })).pending[0]!;
    await app.api.mcp.confirmFromRepo.mutate({
      projectId: project.id,
      key: 'deploys',
      hash: shown.hash,
      confirmed: true,
    });

    const overview = await app.api.projects.overview.query({ projectId: project.id });
    expect(overview.dashboards).toEqual([
      { id: 'deploys', title: 'Deploys', servers: ['deploys'], updatedAt: null },
    ]);
    await app.close();
  });
});
