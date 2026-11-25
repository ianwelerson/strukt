/** The MCP servers a project's (or the app's) dashboards may read, and each server's tools. */
import { useEffect, useState } from 'react';
import { useWorkspace } from '../../data/workspace';
import type { McpServerView, ProjectServerView } from '../../work/mcpTypes';
import { SAMPLE_APP_SERVERS, SAMPLE_SERVERS, SAMPLE_TOOLS } from './sample';
import type { DashboardServer, DashboardTool } from '@strukt/ui-kit/builder';
import type { DashboardScope } from './useDashboardResults';

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

/** Servers that reach the project; `usable` ones are on there and confirmed. Null while loading. */
export function useProjectServers(projectId: string, enabled = true): DashboardServer[] | null {
  const [loaded, setLoaded] = useState<{ projectId: string; servers: DashboardServer[] } | null>(null);
  useEffect(() => {
    let live = true;
    const b = bridge();
    if (!b || !enabled) return;
    b.query<{ servers: ProjectServerView[] }>('mcp.forProject', { projectId })
      .then((r) => {
        if (!live) return;
        setLoaded({
          projectId,
          servers: r.servers.map((s) => ({
            id: s.id,
            displayName: s.displayName,
            usable: s.enabled && !s.off && s.repoState === 'ok' && s.confirmedAt > 0,
          })),
        });
      })
      .catch(() => live && setLoaded({ projectId, servers: [] }));
    return () => {
      live = false;
    };
  }, [projectId, enabled]);
  if (!bridge()) return SAMPLE_SERVERS;
  return loaded?.projectId === projectId ? loaded.servers : null;
}

/**
 * The servers an app dashboard (Home) may read: the ones added for the app, then each
 * project's own (its project's and its whole repo's), carrying the project. A server added for
 * the app is listed once, app-wide. Null while loading.
 */
export function useAppServers(enabled = true): DashboardServer[] | null {
  const projects = useWorkspace((s) => s.projects);
  // One string, so the effect runs again only when the projects themselves change.
  const ids = JSON.stringify(projects.map((p) => [p.id, p.name]));
  const [loaded, setLoaded] = useState<{ ids: string; servers: DashboardServer[] } | null>(null);
  useEffect(() => {
    let live = true;
    const b = bridge();
    if (!b || !enabled) return;
    const list = (JSON.parse(ids) as [string, string][]).map(([id, name]) => ({ id, name }));
    void (async () => {
      const app = await b
        .query<McpServerView[]>('mcp.list')
        .then((all) =>
          all
            .filter((s) => (s.scope ?? 'app') === 'app')
            .map((s) => ({ id: s.id, displayName: s.displayName, usable: s.enabled && s.confirmedAt > 0 })),
        )
        .catch(() => [] as DashboardServer[]);
      const per = await Promise.all(
        list.map((p) =>
          b
            .query<{ servers: ProjectServerView[] }>('mcp.forProject', { projectId: p.id })
            .then((r) =>
              r.servers
                .filter((s) => s.from !== 'app')
                .map((s) => ({
                  id: s.id,
                  displayName: s.displayName,
                  usable: s.enabled && !s.off && s.repoState === 'ok' && s.confirmedAt > 0,
                  project: p.id,
                  projectName: p.name,
                })),
            )
            .catch(() => [] as DashboardServer[]),
        ),
      );
      if (live) setLoaded({ ids, servers: [...app, ...per.flat()] });
    })();
    return () => {
      live = false;
    };
  }, [ids, enabled]);
  if (!bridge()) return SAMPLE_APP_SERVERS;
  return loaded?.ids === ids ? loaded.servers : null;
}

/** The servers a dashboard of this scope may read. */
export function useScopeServers(scope: DashboardScope): DashboardServer[] | null {
  const projectId = 'projectId' in scope ? scope.projectId : null;
  const project = useProjectServers(projectId ?? '', projectId !== null);
  const app = useAppServers(projectId === null);
  return projectId === null ? app : project;
}

interface ToolsState {
  tools: DashboardTool[] | null;
  error: string | null;
}

/** A server's tools as last listed. Null while loading or without a server. */
export function useServerTools(serverId: string | null): ToolsState {
  const [loaded, setLoaded] = useState<(ToolsState & { serverId: string }) | null>(null);
  useEffect(() => {
    let live = true;
    const b = bridge();
    if (!serverId || !b) return;
    b.query<DashboardTool[]>('mcp.tools', { id: serverId })
      .then((tools) => live && setLoaded({ serverId, tools, error: null }))
      .catch(
        () => live && setLoaded({ serverId, tools: [], error: 'The server’s tools could not be read.' }),
      );
    return () => {
      live = false;
    };
  }, [serverId]);
  if (!serverId) return { tools: null, error: null };
  if (!bridge()) return { tools: SAMPLE_TOOLS[serverId] ?? [], error: null };
  return loaded?.serverId === serverId
    ? { tools: loaded.tools, error: loaded.error }
    : { tools: null, error: null };
}
