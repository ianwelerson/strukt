/**
 * Every project's dashboards, for Home's "In projects" list (D18.9): read from each project's
 * `.strukt/dashboards/`. Opening one goes to that project's page.
 */
import { useEffect, useState } from 'react';
import { useWorkspace } from '../../data/workspace';
import { SAMPLE_SPEC } from './sample';
import type { DashboardFile } from '@strukt/ui-kit/builder';

export interface ProjectDashboardRef {
  projectId: string;
  projectName: string;
  id: string;
  title: string;
}

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);

/** Null while loading. */
export function useProjectDashboards(enabled = true): ProjectDashboardRef[] | null {
  const projects = useWorkspace((s) => s.projects);
  const key = JSON.stringify(projects.map((p) => [p.id, p.name]));
  const [loaded, setLoaded] = useState<{ key: string; list: ProjectDashboardRef[] } | null>(null);
  useEffect(() => {
    const b = bridge();
    if (!b || !enabled) return;
    let live = true;
    const list = JSON.parse(key) as [string, string][];
    void Promise.all(
      list.map(([projectId, projectName]) =>
        b
          .query<DashboardFile[]>('dashboards.files.list', { projectId })
          .then((files) =>
            files.filter((f) => f.spec).map((f) => ({ projectId, projectName, id: f.id, title: f.title })),
          )
          .catch(() => [] as ProjectDashboardRef[]),
      ),
    ).then((per) => live && setLoaded({ key, list: per.flat() }));
    return () => {
      live = false;
    };
  }, [key, enabled]);
  if (!bridge()) {
    const first = projects[0];
    return first
      ? [{ projectId: first.id, projectName: first.name, id: SAMPLE_SPEC.id, title: SAMPLE_SPEC.title }]
      : [];
  }
  return loaded?.key === key ? loaded.list : null;
}
