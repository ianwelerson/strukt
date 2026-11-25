/**
 * The MCP servers one project reaches and the repo's servers waiting for you, read with
 * `mcp.forProject`. Overview, Dashboards and the dashboard builder show each server's state
 * from this, through `serverState`, so they agree with Connections and Settings.
 */
import { useCallback, useEffect, useState } from 'react';
import type { ProjectServerView, RepoServerPending } from '../work/mcpTypes';

export interface ProjectMcp {
  servers: ProjectServerView[];
  pending: RepoServerPending[];
}

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

/** Null while loading or without the engine. `reload` reads them again (after a fix). */
export function useProjectMcp(projectId: string | null): { mcp: ProjectMcp | null; reload: () => void } {
  const [loaded, setLoaded] = useState<{ projectId: string; mcp: ProjectMcp } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const b = bridge();
    if (!b || !projectId) return;
    let live = true;
    b.query<ProjectMcp>('mcp.forProject', { projectId })
      .then((r) => live && setLoaded({ projectId, mcp: { servers: r.servers, pending: r.pending ?? [] } }))
      .catch(() => live && setLoaded({ projectId, mcp: { servers: [], pending: [] } }));
    return () => {
      live = false;
    };
  }, [projectId, tick]);
  // Back in front (after an install in Terminal, a sign-in in the browser): read them again.
  useEffect(() => {
    if (!projectId) return;
    const again = () => document.visibilityState !== 'hidden' && setTick((t) => t + 1);
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [projectId]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { mcp: loaded && loaded.projectId === projectId ? loaded.mcp : null, reload };
}
