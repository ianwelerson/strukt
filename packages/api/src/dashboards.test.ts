import { createDashboards, memorySpecSource, type McpCaller } from '@strukt/core';
import { afterEach, describe, expect, it } from 'vitest';
import { listProcedures } from './index';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let daemon: TestDaemon | undefined;
afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
});

const SPEC = {
  version: 1,
  id: 'uptime',
  title: 'Uptime',
  sources: {
    up: { server: 'status', tool: 'monitors', read: { from: 'text-json', path: '$.monitors' }, link: 'url' },
  },
  widgets: [
    {
      id: 'health',
      type: 'status',
      x: 0,
      y: 0,
      w: 6,
      h: 2,
      data: { source: 'up' },
      props: { label: 'Monitors' },
    },
  ],
};

describe('dashboards over the API', () => {
  it('lists, confirms, refreshes and shows results', async () => {
    const called: string[] = [];
    const mcp: McpCaller = {
      server: (_p, id) => (id === 'status' ? { key: id, displayName: 'Status', enabled: true } : null),
      listTools: async () => [{ name: 'monitors', annotations: { readOnlyHint: true } }],
      callTool: async (_p, _s, tool) => {
        called.push(tool);
        return {
          text: JSON.stringify({
            monitors: [{ name: 'web', state: 'up', url: 'https://example.com/m/web' }],
          }),
        };
      },
    };
    daemon = await startTestDaemon({}, (core) => ({
      dashboards: createDashboards({
        database: core.database,
        specs: memorySpecSource([{ projectId: null, spec: SPEC }]),
        mcp,
      }),
    }));
    const { api } = daemon.client();
    expect(await api.dashboards.list.query({})).toMatchObject([{ id: 'uptime', needsApproval: 1 }]);
    const before = await api.dashboards.get.query({ dashboardId: 'uptime' });
    expect(before.results.health!.error).toContain('Confirm');
    expect(await api.dashboards.approve.mutate({ dashboardId: 'uptime' })).toEqual({
      approved: ['up'],
      refused: [],
    });
    const view = await api.dashboards.refresh.mutate({ projectId: null, dashboardId: 'uptime' });
    expect(view.results.health!.rows).toEqual([
      { name: 'web', state: 'up', url: 'https://example.com/m/web', _link: 'https://example.com/m/web' },
    ]);
    expect(called).toEqual(['monitors']);
    await expect(api.dashboards.get.query({ dashboardId: 'nope' })).rejects.toThrow(
      'no dashboard called nope',
    );
  });

  it('tests one source once and saves nothing', async () => {
    const mcp: McpCaller = {
      server: (_p, id) => (id === 'status' ? { key: id, displayName: 'Status', enabled: true } : null),
      listTools: async () => [
        { name: 'monitors', annotations: { readOnlyHint: true } },
        { name: 'pause', annotations: { readOnlyHint: false } },
      ],
      callTool: async () => ({ text: JSON.stringify({ monitors: [{ name: 'web', state: 'up' }] }) }),
    };
    daemon = await startTestDaemon({}, (core) => ({
      dashboards: createDashboards({
        database: core.database,
        specs: memorySpecSource([{ projectId: null, spec: SPEC }]),
        mcp,
      }),
    }));
    const { api } = daemon.client();
    const source = { ...SPEC.sources.up, read: { from: 'text-json' as const, path: '$.monitors' } };
    expect(await api.dashboards.test.mutate({ source })).toMatchObject({
      rows: [{ name: 'web', state: 'up' }],
      error: null,
    });
    const refused = await api.dashboards.test.mutate({ source: { ...source, tool: 'pause' } });
    expect(refused.rows).toEqual([]);
    expect(refused.error).toBeTruthy();
    // Nothing was confirmed or cached by the test.
    expect(await api.dashboards.list.query({})).toMatchObject([{ id: 'uptime', needsApproval: 1 }]);
  });

  it('declares its procedures: reads are read, actions ask first', () => {
    const tiers = Object.fromEntries(
      listProcedures()
        .filter((p) => p.path.startsWith('dashboards.'))
        .map((p) => [p.path, p.meta?.tier]),
    );
    expect(tiers).toEqual({
      'dashboards.list': 'read',
      'dashboards.get': 'read',
      'dashboards.refresh': 'confirm',
      'dashboards.approve': 'confirm',
      'dashboards.setView': 'confirm',
      'dashboards.unmarkedCall': 'read',
      'dashboards.allowUnmarked': 'confirm',
      'dashboards.test': 'confirm',
      'dashboards.files.list': 'read',
      'dashboards.files.save': 'confirm',
      'dashboards.files.remove': 'confirm',
      'dashboards.files.copy': 'confirm',
      'dashboards.changes.list': 'read',
      'dashboards.changes.save': 'confirm',
      'dashboards.changes.commit': 'confirm',
      'dashboards.repo.status': 'read',
      'dashboards.repo.connect': 'confirm',
      'dashboards.repo.disconnect': 'confirm',
      'dashboards.repo.fetch': 'confirm',
      'dashboards.repo.share': 'confirm',
      'dashboards.repo.resolve': 'confirm',
    });
  });
});
