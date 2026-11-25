import {
  createDashboards,
  projectSpecSource,
  smallModelReader,
  type Core,
  type DashboardSpecSource,
  type DashboardsService,
  type McpCaller,
} from '@strukt/core';
import type { McpHost } from '@strukt/provider-mcp';
import type { Logger } from '@strukt/shared';
import type { HousekeepingJob } from './engine/housekeeping';

/** The scheduler looks for due sources this often; each source keeps its own interval. */
export const DASHBOARDS_TICK_MS = 60_000;

/**
 * The engine's MCP port over the daemon's host: a project's sources reach the servers that
 * reach that project (app, project and repo servers, D18.2); app dashboards reach app servers.
 */
export function hostMcpCaller(host: McpHost): McpCaller {
  const find = (projectId: string | null, serverId: string) => {
    if (projectId) {
      const s = host.serversFor(projectId).find((x) => x.id === serverId);
      return s ? { ...s, off: s.off || s.repoState !== 'ok' } : null;
    }
    const s = host.list().find((x) => x.id === serverId && x.scope === 'app');
    return s ? { ...s, off: false } : null;
  };
  return {
    server(projectId, serverId) {
      let s: ReturnType<typeof find>;
      try {
        s = find(projectId, serverId);
      } catch {
        return null;
      }
      if (!s) return null;
      return { key: s.id, displayName: s.displayName, enabled: s.enabled && !s.off };
    },
    async listTools(_projectId, serverId) {
      // Tools as last listed; a server never listed is started once to list them.
      if (!host.tools({ id: serverId }).length) await host.check({ id: serverId });
      return host.tools({ id: serverId });
    },
    async callTool(projectId, serverId, tool, args, options) {
      return projectId
        ? host.callFor(projectId, serverId, tool, args, options)
        : host.call(serverId, tool, args, options);
    },
    async readResource(projectId, serverId, uri, options) {
      return projectId
        ? host.readResourceFor(projectId, serverId, uri, options)
        : host.readResource(serverId, uri, options);
    },
    missingName(projectId, serverId) {
      if (!projectId) return null;
      try {
        return host.pendingFromRepo(projectId).find((p) => p.key === serverId)?.displayName ?? null;
      } catch {
        return null;
      }
    },
  };
}

/**
 * Dashboards for the daemon: project specs from each repo's `.strukt/dashboards/`, app specs
 * from `<data>/dashboards/`, refreshed by an housekeeping job with the travel mode, presence and
 * memory rules.
 */
export function startDashboards(options: {
  core: Core;
  mcp: McpHost;
  home: string;
  log: Logger;
  away: (now: number) => boolean;
  specs?: DashboardSpecSource;
}): { service: DashboardsService; job: HousekeepingJob } {
  const { core } = options;
  const specs =
    options.specs ??
    projectSpecSource({
      files: core.dashboardFiles,
      projectIds: () => core.projects.list().map((p) => p.id),
      app: {
        list: () =>
          core.appDashboardFiles.list().map((f) => ({
            projectId: null,
            id: f.id,
            spec: f.spec,
            ...(f.problem ? { problem: f.problem } : {}),
          })),
      },
    });
  const service = createDashboards({
    database: core.database,
    specs,
    mcp: hostMcpCaller(options.mcp),
    env: (projectId, name) => {
      const env = core.environments
        .list({ projectId })
        .find((e) => e.name.toLowerCase() === name.toLowerCase());
      return env ? { name: env.name, url: env.url, branch: env.baseBranch } : null;
    },
    calls: core.calls.recorder,
    // Sources read with AI (ADR 0017): the small model, each run in Activity for the project.
    model: smallModelReader({
      smallModel: () => core.ai.registry.find('small_model'),
      calls: core.calls.recorder,
    }),
    network: () => ({ offline: core.travel.offline(), lowBandwidth: core.travel.lowBandwidth() }),
    away: options.away,
    memoryLevel: () => core.memory.level(),
    // A sleep or a dropped connection cuts calls in flight; the sources stay due.
    interrupted: () => core.interrupts.signal(),
    log: options.log,
  });
  return {
    service,
    job: {
      name: 'dashboards',
      intervalMs: DASHBOARDS_TICK_MS,
      // The engine slows each source itself and skips everything offline.
      slowWhenAway: false,
      network: true,
      run: () => service.tick(),
    },
  };
}
