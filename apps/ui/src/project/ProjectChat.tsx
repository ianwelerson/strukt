/**
 * The project chat (D18.4): Home's chat, cards and chapters, scoped to one project. It runs
 * its own session in the engine (projectChat.*), and its turns count toward the project.
 */
import { useEffect, useMemo } from 'react';
import { useWorkspace } from '../data/workspace';
import { useUi } from '../store';
import { Chat, type ChatScope } from '../home/Home';
import {
  ChatStoreProvider,
  createChatStore,
  HOME_LIVE_POLL_MS,
  HOME_POLL_MS,
  type HomeStore,
} from '../home/useHome';
import { askAiForDashboard } from './dashboards/withAi';
import { useProjectPage } from './useProject';

/** One chat state per project, kept while the app runs so switching tabs keeps it. */
const stores = new Map<string, HomeStore>();
export function projectChatStore(projectId: string): HomeStore {
  let store = stores.get(projectId);
  if (!store) {
    store = createChatStore(projectId);
    stores.set(projectId, store);
  }
  return store;
}

/**
 * "Explore this server": asks the project's chat to read an MCP server's tools and say what
 * could be watched. The Connections tab calls this too.
 */
export async function exploreServer(projectId: string, serverId: string): Promise<boolean> {
  const out = await projectChatStore(projectId)
    .getState()
    .act('projectChat.explore', { projectId, server: serverId });
  return out !== undefined;
}

/**
 * "Build with AI" (D18.7): opens the project's chat and starts a dashboard conversation, from
 * one server's tools or about one existing dashboard. The agent samples only read-only tools
 * and saves nothing until you confirm its card. The Dashboards tab and Connections call this.
 */
export async function startDashboardChat(
  projectId: string,
  context: { serverId?: string; dashboardId?: string } = {},
): Promise<boolean> {
  useUi.getState().go({ project: projectId, tab: 'chat' });
  const out = await projectChatStore(projectId)
    .getState()
    .act('projectChat.dashboard', {
      projectId,
      ...(context.serverId ? { server: context.serverId } : {}),
      ...(context.dashboardId ? { dashboardId: context.dashboardId } : {}),
    });
  return out !== undefined;
}

export function ProjectChat({ projectId }: { projectId: string }) {
  const store = projectChatStore(projectId);
  const name = useWorkspace((s) => s.projects.find((p) => p.id === projectId)?.name ?? 'this project');
  const servers = useProjectPage((s) =>
    s.projectId === projectId ? s.overview?.integrations.servers : undefined,
  );
  const running = store((s) => Boolean(s.timeline?.running));
  useEffect(() => {
    const load = store.getState().load;
    void load();
    const timer = setInterval(() => void load(), running ? HOME_LIVE_POLL_MS : HOME_POLL_MS);
    return () => clearInterval(timer);
  }, [store, running]);
  const scope = useMemo<ChatScope>(
    () => ({
      name,
      servers: (servers ?? []).map((m) => ({ id: m.id, name: m.name })),
      explore: (serverId) => void exploreServer(projectId, serverId),
      // The builder in the Dashboards tab, not this chat (D18.7).
      dashboard: (serverId) => askAiForDashboard(projectId, { serverId }),
    }),
    [name, servers, projectId],
  );
  return (
    <ChatStoreProvider store={store}>
      <Chat scope={scope} />
    </ChatStoreProvider>
  );
}
