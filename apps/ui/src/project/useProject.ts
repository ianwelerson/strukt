import { create } from 'zustand';
import { errorText } from '../home/useHome';
import { useUi } from '../store';
import { sampleOverview } from './sample';
import type { ProjectOverview } from './types';

/** While a project's page is open it is read again this often. */
export const PROJECT_POLL_MS = 10_000;

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

interface ProjectPageState {
  projectId: string | null;
  period: 'week' | 'month';
  overview: ProjectOverview | null;
  error: string | null;
  /** The plain-browser preview: the mock's sample instead of the engine. */
  preview: boolean;
  load: (projectId: string) => Promise<void>;
  setPeriod: (period: 'week' | 'month') => void;
}

export const useProjectPage = create<ProjectPageState>()((set, get) => ({
  projectId: null,
  period: 'month',
  overview: null,
  error: null,
  preview: !bridge(),
  async load(projectId) {
    // Another project's page: drop the old numbers so they never show under the new name.
    if (get().projectId !== projectId) set({ projectId, overview: null, error: null });
    const period = get().period;
    try {
      const b = bridge();
      const overview = b
        ? await b.query<ProjectOverview>('projects.overview', { projectId, period })
        : sampleOverview(projectId, period);
      if (get().projectId === projectId && get().period === period) set({ overview, error: null });
    } catch (e) {
      set({ error: errorText(e) });
    }
  },
  setPeriod(period) {
    set({ period });
    const id = get().projectId;
    if (id) void get().load(id);
  },
}));

/** Opens Settings › Projects on this project, on one of its tabs when given ('space' for checks). */
export function openProjectSettings(projectId: string, tab?: string) {
  const ui = useUi.getState();
  ui.setSettingsSection('projects');
  ui.setSettingsProject(projectId);
  ui.setSettingsProjectTab(tab ?? null);
  ui.go({ view: 'settings' });
}
