/**
 * No secret at rest in a data folder (brief 12): a daemon on a temp home, with its real log file,
 * gets a tracker key, an MCP server's token and an API source's bearer token and secret header,
 * uses them (a sync, a tool call, a refresh, an agent session), sees them echoed back in an error
 * and in a row, then stops. No file in the home (the database and its WAL, logs, caches) holds
 * any of the values. Secrets live in memory here, as the Keychain holds them in the app.
 */
import { createDaemonClient } from '@strukt/api';
import { memorySpecSource } from '@strukt/core';
import { fakeApi, fakeResolver, fakeTrackerServer, memoryConnector } from '@strukt/provider-mcp/testing';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { createFakeProvider, createFakeTracker } from '@strukt/providers/testing';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDaemon, type RunningDaemon } from './daemon';

const dirs: string[] = [];
let daemon: RunningDaemon | undefined;
afterEach(async () => {
  await daemon?.stop('asked');
  daemon = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const LINEAR_KEY = 'lin_api_REST7xK2mQ9vL4pN8sT1wY6zB3cD5fG0hJ';
const JIRA_TOKEN = 'ATATT3xFfGF0REST-jira-9q8w7e6r5t4y3u2i1o';
const API_TOKEN = 'an_live_REST_0123456789abcdefXYZ';
const API_HEADER = 'ws_secret_REST_6655443322';
const SECRETS = [LINEAR_KEY, JIRA_TOKEN, API_TOKEN, API_HEADER];

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? filesUnder(p) : e.isFile() ? [p] : [];
  });
}

describe('secrets at rest', () => {
  it('leaves no key or token in any file of the data folder', async () => {
    const home = mkdtempSync(join(tmpdir(), 'strukt-dmn-rest-'));
    dirs.push(home);
    let echo = false;
    const api = fakeApi({
      '/v1/stats': (req) =>
        echo
          ? {
              status: 401,
              body: `bad key ${req.headers.Authorization} for ${req.headers['X-Workspace-Key']}`,
            }
          : { body: { days: [{ sent: 3, note: `token ${API_TOKEN}` }] } },
    });
    const registry = new ProviderRegistry()
      .register(
        { kind: 'agent', id: 'claude', displayName: 'Fake', auth: 'none', tested: true },
        createFakeProvider({ id: 'claude', capabilities: { mcp: true } }),
      )
      .register(
        {
          kind: 'tracker',
          id: 'linear',
          displayName: 'Linear',
          auth: 'api_key',
          secret: 'linear.apiKey',
          tested: true,
        },
        createFakeTracker({ id: 'linear', items: [{ key: 'ENG-1', title: 'One', status: 'st-todo' }] }),
      );
    const started = await runDaemon({
      home,
      providers: registry,
      secrets: memorySecretStore(),
      agentSandbox: false,
      governor: false,
      mcpConnector: memoryConnector({ 'jira-mcp': fakeTrackerServer({ token: JIRA_TOKEN }) }),
      mcpApi: { resolve: fakeResolver({ 'api.example.com': '93.184.216.34' }), send: api.send },
      dashboardSpecs: memorySpecSource([
        {
          projectId: null,
          spec: {
            version: 1,
            id: 'stats',
            title: 'Stats',
            sources: {
              days: { server: 'stats', tool: 'fetch', read: { from: 'structured', path: '$.days' } },
            },
            widgets: [
              {
                id: 'n',
                type: 'stat',
                x: 0,
                y: 0,
                w: 3,
                h: 1,
                data: { source: 'days', reduce: 'count' },
                props: { label: 'Days' },
              },
            ],
          },
        },
      ]),
    });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    try {
      await app.api.integrations.connect.mutate({ providerId: 'linear', secret: LINEAR_KEY });
      await app.api.mcp.add.mutate({
        id: 'jira',
        displayName: 'Jira',
        config: {
          transport: 'stdio',
          command: 'npx',
          args: ['-y', 'jira-mcp'],
          secretEnv: ['JIRA_API_TOKEN'],
        },
        secrets: { JIRA_API_TOKEN: JIRA_TOKEN },
        confirmed: true,
      });
      await app.api.mcp.add.mutate({
        id: 'stats',
        displayName: 'Stats',
        config: {
          transport: 'api',
          url: 'https://api.example.com/v1/stats',
          auth: { type: 'bearer' },
          secretHeaders: ['X-Workspace-Key'],
        },
        secrets: { Authorization: API_TOKEN, 'X-Workspace-Key': API_HEADER },
        confirmed: true,
      });
      // Use them all: a sync, a tool call, a refresh, a sample, an agent session.
      await app.api.work.refresh.mutate({});
      await daemon.mcp.call('jira', 'jira_search', { jql: 'assignee = currentUser()' });
      await app.api.dashboards.approve.mutate({ dashboardId: 'stats' });
      const ok = await app.api.dashboards.refresh.mutate({ dashboardId: 'stats' });
      expect(JSON.stringify(ok)).not.toContain(API_TOKEN);
      const folder = mkdtempSync(join(tmpdir(), 'strukt-dmn-rest-repo-'));
      dirs.push(folder);
      const project = daemon.core.projects.create({ repoPath: folder, name: 'web' });
      const space = daemon.core.spaces.create({
        projectId: project.id,
        title: 'T',
        branch: 'b',
        base: 'main',
        worktreePath: folder,
      });
      await app.api.ai.send.mutate({ spaceId: space.id, text: 'hello' });
      // The API echoes both secrets in an error.
      echo = true;
      const bad = await app.api.dashboards.refresh.mutate({ dashboardId: 'stats' });
      expect(JSON.stringify(bad)).not.toContain(API_TOKEN);
      expect(JSON.stringify(bad)).not.toContain(API_HEADER);
      await app.api.mcp.discover.query({ id: 'stats' }).catch(() => null);
      // A Jira call with a wrong token fails, and its error is logged.
      await daemon.mcp.call('jira', 'no_such_tool', {}).catch(() => null);
    } finally {
      await app.close();
    }
    await daemon.stop('asked');
    daemon = undefined;

    const files = filesUnder(home);
    expect(files.some((f) => f.endsWith('strukt.db'))).toBe(true);
    expect(files.some((f) => f.includes('log'))).toBe(true);
    const leaks: string[] = [];
    for (const file of files) {
      if (statSync(file).size > 64 * 1024 * 1024) continue;
      const text = readFileSync(file).toString('latin1');
      for (const secret of SECRETS) if (text.includes(secret)) leaks.push(`${file}: ${secret.slice(0, 8)}…`);
    }
    expect(leaks).toEqual([]);
  }, 60_000);
});
