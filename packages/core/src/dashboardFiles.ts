import {
  DashboardSpecSchema,
  PROJECT_DASHBOARDS_DIR,
  readStruktJson,
  removeStruktFile,
  STRUKT_DIR,
  linkFree,
  StruktError,
  writeStruktJson,
  type DashboardSpec,
} from '@strukt/shared';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { HomeChangeView } from './homeDashboards';
import type { ProjectsService } from './projects';

/**
 * A project's dashboard specs as files in its repo's `.strukt/dashboards/<id>.json` (D18.1,
 * ADR 0015), checked against the dashboard spec (D18.6). The engine (D18.5) reads specs through
 * this; values, history and approvals never come here.
 */

export interface DashboardFileEntry {
  id: string;
  /** Relative to `.strukt/`. */
  path: string;
  title: string;
  spec: DashboardSpec | null;
  /** Why the file can't be used (not valid JSON, not a valid spec). */
  problem?: string;
  /** Home's shared dashboards only: your change the repo's default branch doesn't have yet. */
  change?: HomeChangeView;
}

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function createDashboardFiles(deps: { projects: ProjectsService }) {
  const rootOf = (projectId: string) => deps.projects.summary(projectId).repoPath;
  const rel = (id: string) => `${PROJECT_DASHBOARDS_DIR}/${id}.json`;
  const parse = (id: string, raw: Record<string, unknown> | null): DashboardFileEntry => {
    if (!raw) return { id, path: rel(id), title: id, spec: null, problem: 'Not valid JSON.' };
    const parsed = DashboardSpecSchema.safeParse(raw);
    if (!parsed.success)
      return {
        id,
        path: rel(id),
        title: typeof raw.title === 'string' ? raw.title : id,
        spec: null,
        problem: parsed.error.issues[0]?.message ?? 'Not a valid dashboard.',
      };
    const spec = parsed.data as DashboardSpec;
    return { id, path: rel(id), title: spec.title, spec };
  };

  return {
    /** Every dashboard file in the project's repo. */
    list(projectId: string): DashboardFileEntry[] {
      const root = rootOf(projectId);
      const dir = path.join(root, STRUKT_DIR, PROJECT_DASHBOARDS_DIR);
      if (!existsSync(dir) || !linkFree(root, dir)) return [];
      return readdirSync(dir)
        .filter((n) => n.endsWith('.json') && ID.test(n.slice(0, -5)))
        .sort()
        .map((n) => n.slice(0, -5))
        .map((id) => parse(id, readStruktJson(root, rel(id))));
    },

    /** One dashboard's spec, or null when there is no valid file. */
    get(projectId: string, id: string): DashboardSpec | null {
      if (!ID.test(id)) return null;
      return parse(id, readStruktJson(rootOf(projectId), rel(id))).spec;
    },

    /** Saves a spec after checking it; the file is a change you then commit (Saved in the repo). */
    save(projectId: string, spec: unknown): DashboardSpec {
      const parsed = DashboardSpecSchema.safeParse(spec);
      if (!parsed.success)
        throw new StruktError('INVALID_INPUT', parsed.error.issues[0]?.message ?? 'Not a valid dashboard.');
      const data = parsed.data as DashboardSpec;
      if (!ID.test(data.id))
        throw new StruktError('INVALID_INPUT', 'A dashboard id is lowercase letters, numbers and dashes.');
      writeStruktJson(rootOf(projectId), rel(data.id), data);
      return data;
    },

    remove(projectId: string, id: string): void {
      if (!ID.test(id)) throw new StruktError('INVALID_INPUT', 'Not a dashboard id.');
      removeStruktFile(rootOf(projectId), rel(id));
    },
  };
}
export type DashboardFiles = ReturnType<typeof createDashboardFiles>;
