// A server's tools for the builder (the kit's host): they come from the plugin's worker
// (`dash.tools`), which lists them over Strukt's own MCP and API connection code.
import { useEffect, useState } from 'react';
import type { OrcaFrameApi } from 'orca/frame';
import type { DashboardTool } from '@strukt/ui-kit/builder';

const orca = () => (window as unknown as { orca: OrcaFrameApi }).orca;
let projectId: string | null = null;
/** The project whose connections the builder lists: set by the editor once it knows. */
export function setBuilderProject(id: string | null) {
  projectId = id;
}

interface ToolsState {
  tools: DashboardTool[] | null;
  error: string | null;
}

export function useServerTools(serverId: string | null): ToolsState {
  const [loaded, setLoaded] = useState<(ToolsState & { key: string }) | null>(null);
  const key = `${projectId}|${serverId}`;
  useEffect(() => {
    let live = true;
    if (!serverId || !projectId) return;
    orca()
      .plugin.request('dash.tools', { projectId, serverId }, { timeoutMs: 30_000 })
      .then((r) => live && setLoaded({ key, tools: r.tools as DashboardTool[], error: r.error }))
      .catch((e: Error) => live && setLoaded({ key, tools: [], error: e.message }));
    return () => {
      live = false;
    };
  }, [key]);
  if (!serverId) return { tools: null, error: null };
  return loaded?.key === key ? { tools: loaded.tools, error: loaded.error } : { tools: null, error: null };
}
