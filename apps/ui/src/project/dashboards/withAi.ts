/**
 * Every way into building a dashboard with AI (D18.7): the Dashboards tab's New dashboard and
 * Change with AI, a server's Make a dashboard, the project overview's Dashboards card and Home's
 * Dashboards. Each opens the dashboard builder inside the Dashboards tab (the project's, or
 * Home's for app dashboards), never a generic chat.
 */
import { create } from 'zustand';
import { useUi } from '../../store';

export interface DashboardChatTarget {
  /** Start from this server's tools. */
  serverId?: string;
  /** Change this dashboard. */
  dashboardId?: string;
}

/** A builder another screen asked for, waiting for its Dashboards tab to open it. */
export interface BuilderRequest extends DashboardChatTarget {
  /** The project, or null for Home's app dashboards. */
  projectId: string | null;
  nonce: number;
}

let nonce = 0;
export const useBuilderRequest = create<{
  request: BuilderRequest | null;
  take: (projectId: string | null) => BuilderRequest | null;
}>()((set, get) => ({
  request: null,
  take(projectId) {
    const r = get().request;
    if (!r || r.projectId !== projectId) return null;
    set({ request: null });
    return r;
  },
}));

/**
 * Opens the Dashboards tab with the builder: a new dashboard (from a server's tools when given)
 * or a change to one. The builder samples only read-only tools and saves nothing until you
 * confirm its card.
 */
export function askAiForDashboard(projectId: string | null, target: DashboardChatTarget = {}): void {
  useBuilderRequest.setState({ request: { projectId, ...target, nonce: ++nonce } });
  const ui = useUi.getState();
  if (projectId !== null) {
    ui.go({ project: projectId, tab: 'dashboards' });
    return;
  }
  ui.setHomeTab('dashboards');
  ui.go({ view: 'home' });
}
