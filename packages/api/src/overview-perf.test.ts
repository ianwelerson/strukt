/**
 * A project's page stays fast as dashboards and their kept history grow (F-005). The page polls
 * projects.overview every 10 s; it used to run a dozen git commands for `.strukt/` and work out
 * every dashboard's widgets twice, so it grew past 500 ms in two hours of use.
 */
import { createDashboards, memorySpecSource, type McpCaller } from '@strukt/core';
import { dashboardHistory, dashboardSources } from '@strukt/db';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let daemon: TestDaemon | undefined;
let repo: string | undefined;
afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
  if (repo) rmSync(repo, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
const DASHBOARDS = 10;
const SOURCES = 4;
/** Two hours of a kept source refreshed every minute, 20 rows each time. */
const HISTORY = 120;

describe("a project's page", () => {
  it(
    'answers under budget with 10 dashboards, 2 h of history and pending .strukt/ files',
    { timeout: 60_000 },
    async () => {
      repo = mkdtempSync(join(tmpdir(), 'strukt-overview-'));
      git(repo, 'init', '-q', '-b', 'main');
      git(repo, 'config', 'user.email', 'dev@example.test');
      git(repo, 'config', 'user.name', 'Dev');
      writeFileSync(join(repo, 'README.md'), 'x');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'init');
      git(repo, 'branch', 'strukt/config');
      git(repo, 'branch', 'strukt/config-2');
      mkdirSync(join(repo, '.strukt', 'dashboards'), { recursive: true });
      const specs = Array.from({ length: DASHBOARDS }, (_, i) => ({
        version: 1,
        id: `d${i}`,
        title: `D${i}`,
        sources: Object.fromEntries(
          Array.from({ length: SOURCES }, (_, k) => [
            `s${k}`,
            { server: `srv${k}`, tool: 'list', read: { from: 'structured', path: '$.items' }, keep: '7d' },
          ]),
        ),
        widgets: Array.from({ length: SOURCES }, (_, k) => ({
          id: `w${k}`,
          type: 'line',
          x: 0,
          y: k * 2,
          w: 6,
          h: 2,
          data: { source: `s${k}` },
          props: { label: `W${k}`, x: '_at', series: [{ field: 'value', label: 'Value' }] },
        })),
      }));
      for (const spec of specs)
        writeFileSync(join(repo, '.strukt', 'dashboards', `${spec.id}.json`), JSON.stringify(spec));
      const mcp: McpCaller = {
        server: (_p, id) => ({ key: id, displayName: id, enabled: true }),
        listTools: async () => [{ name: 'list', annotations: { readOnlyHint: true } }],
        callTool: async () => ({ text: '{}' }),
      };
      const specSource = memorySpecSource([]);
      daemon = await startTestDaemon({}, (core) => ({
        dashboards: createDashboards({ database: core.database, specs: specSource, mcp }),
      }));
      const project = daemon.core.projects.create({ repoPath: repo, name: 'web' });
      for (const spec of specs) specSource.set(project.id, spec);
      const { db } = daemon.database;
      const now = Date.now();
      for (const spec of specs)
        for (let k = 0; k < SOURCES; k++) {
          db.insert(dashboardSources)
            .values({
              scope: project.id,
              dashboardId: spec.id,
              sourceId: `s${k}`,
              callKey: 'k',
              state: 'ok',
              rows: [],
              fetchedAt: now,
              attemptedAt: now,
            })
            .run();
          for (let m = 0; m < HISTORY; m++)
            db.insert(dashboardHistory)
              .values({
                scope: project.id,
                dashboardId: spec.id,
                sourceId: `s${k}`,
                at: now - m * 60_000,
                rows: Array.from({ length: 20 }, (_, j) => ({ value: j, name: `n${j}` })),
              })
              .run();
        }
      const { api } = daemon.client();
      const first = await api.projects.overview.query({ projectId: project.id });
      expect(first.dashboards).toHaveLength(DASHBOARDS);
      expect(first.dashboards[0]).toMatchObject({ id: 'd0', servers: ['srv0', 'srv1', 'srv2', 'srv3'] });
      expect(first.savedInRepo).toMatchObject({ state: 'changes' });
      expect(first.savedInRepo!.changed).toHaveLength(DASHBOARDS);

      const times: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t = performance.now();
        await api.projects.overview.query({ projectId: project.id });
        times.push(performance.now() - t);
      }
      times.sort((a, b) => a - b);
      const p95 = times[Math.floor(times.length * 0.95) - 1]!;
      const median = times[Math.floor(times.length / 2)]!;
      // The diagnostics' budget for a procedure is 250 ms; it ran 525 ms before. A cached status
      // answers in about 10 ms; the margin is for a busy Mac running other tests.
      expect(median).toBeLessThan(60);
      expect(p95).toBeLessThan(250);

      // A new .strukt/ file shows on the next read: the cached status follows the files.
      writeFileSync(join(repo, '.strukt', 'dashboards', 'extra.json'), '{}');
      const after = await api.projects.overview.query({ projectId: project.id });
      expect(after.savedInRepo!.changed).toHaveLength(DASHBOARDS + 1);
      // And a commit of them too.
      git(repo, 'add', '.strukt');
      git(repo, 'commit', '-qm', 'config');
      expect((await api.projects.overview.query({ projectId: project.id })).savedInRepo).toMatchObject({
        state: 'clean',
        changed: [],
      });
    },
  );
});
