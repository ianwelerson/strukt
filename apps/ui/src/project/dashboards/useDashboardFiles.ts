/**
 * Dashboard files through the engine's `dashboards.files.*`: a project's
 * (`.strukt/dashboards/*.json`), or with `projectId: null` Home's app dashboards in Strukt's
 * data folder. The plain-browser preview keeps them in memory, starting with a sample.
 */
import type { DashboardSpec } from '@strukt/shared/browser';
import { create } from 'zustand';
import { errorText } from '../../home/useHome';
import {
  SAMPLE_APP_SPEC,
  SAMPLE_COMPARE_SPEC,
  SAMPLE_ISSUES_SPEC,
  SAMPLE_SPEC,
  SAMPLE_UPTIME_SPEC,
} from './sample';
import type { DashboardFile } from '@strukt/ui-kit/builder';

const bridge = () => (typeof window !== 'undefined' ? window.strukt : undefined);
const fileOf = (spec: DashboardSpec): DashboardFile => ({
  id: spec.id,
  path: `dashboards/${spec.id}.json`,
  title: spec.title,
  spec,
});

/** The store's key for a scope: a project's id, or the app's. */
const keyOf = (projectId: string | null) => projectId ?? '@app';

/** The preview's files, by scope. */
const previewFiles = new Map<string, DashboardFile[]>();
const preview = (projectId: string | null) => {
  const key = keyOf(projectId);
  if (!previewFiles.has(key))
    previewFiles.set(
      key,
      projectId === null
        ? [fileOf(SAMPLE_APP_SPEC)]
        : [SAMPLE_SPEC, SAMPLE_ISSUES_SPEC, SAMPLE_UPTIME_SPEC, SAMPLE_COMPARE_SPEC].map(fileOf),
    );
  return previewFiles.get(key)!;
};

/** What `dashboards.files.copy` answers. */
export interface DashboardCopied {
  dashboardId: string;
  title: string;
  path: string;
}

/** The preview's copy: the same remapping the engine does. */
function previewCopy(from: string | null, to: string | null, id: string): DashboardCopied {
  const spec = preview(from).find((f) => f.id === id)?.spec;
  if (!spec) throw new Error(`There is no dashboard called ${id}.`);
  const sources: DashboardSpec['sources'] = {};
  for (const [k, { project, ...rest }] of Object.entries(spec.sources)) {
    if (to === null) sources[k] = { ...rest, project: from! };
    else if (project === undefined || project === to) sources[k] = rest;
    else throw new Error(`${k} reads a server of another project.`);
  }
  const list = preview(to);
  let next = spec.id;
  for (let n = 2; list.some((f) => f.id === next); n++) next = `${spec.id}-${n}`;
  list.push(fileOf({ ...structuredClone(spec), id: next, sources }));
  return {
    dashboardId: next,
    title: spec.title,
    path: to === null ? `dashboards/${next}.json` : `.strukt/dashboards/${next}.json`,
  };
}

interface DashboardFilesState {
  /** The scope the files are for (`keyOf`), or null before the first load. */
  scope: string | null;
  files: DashboardFile[] | null;
  error: string | null;
  /** A project's files, or the app's (`null`). */
  load: (projectId: string | null) => Promise<void>;
  /** Writes the spec's file; `create` refuses to replace one that is there. Throws in plain words. */
  save: (projectId: string | null, spec: DashboardSpec, create?: boolean) => Promise<DashboardSpec>;
  remove: (projectId: string | null, id: string) => Promise<void>;
  /**
   * Copies a dashboard between a project and Home (`null`) under a free id; its sources name
   * their project in Home only. Throws in plain words.
   */
  copy: (from: string | null, to: string | null, id: string) => Promise<DashboardCopied>;
  /** Whether the files shown are this scope's. */
  isFor: (projectId: string | null) => boolean;
  /** A dashboard to open when its scope's tab opens next (Home's "In projects" list). */
  opening: { scope: string; id: string } | null;
  openNext: (projectId: string | null, id: string) => void;
  /** The dashboard asked for this scope, once. */
  takeOpening: (projectId: string | null) => string | null;
}

export const useDashboardFiles = create<DashboardFilesState>()((set, get) => ({
  scope: null,
  files: null,
  error: null,
  isFor: (projectId) => get().scope === keyOf(projectId),
  opening: null,
  openNext: (projectId, id) => set({ opening: { scope: keyOf(projectId), id } }),
  takeOpening(projectId) {
    const o = get().opening;
    if (!o || o.scope !== keyOf(projectId)) return null;
    set({ opening: null });
    return o.id;
  },
  async load(projectId) {
    const key = keyOf(projectId);
    if (get().scope !== key) set({ scope: key, files: null, error: null });
    try {
      const b = bridge();
      const files = b
        ? await b.query<DashboardFile[]>('dashboards.files.list', { projectId })
        : [...preview(projectId)];
      if (get().scope === key) set({ files, error: null });
    } catch (e) {
      if (get().scope === key) set({ error: errorText(e) });
    }
  },
  async save(projectId, spec, create) {
    const b = bridge();
    let saved: DashboardSpec;
    try {
      if (b) {
        saved = await b.write<DashboardSpec>('dashboards.files.save', {
          projectId,
          spec,
          ...(create ? { create: true } : {}),
        });
      } else {
        const list = preview(projectId);
        if (create && list.some((f) => f.id === spec.id))
          throw new Error(
            `A dashboard named ${spec.id} is already ${projectId === null ? 'in Home' : 'in this project'}.`,
          );
        saved = spec;
        const i = list.findIndex((f) => f.id === spec.id);
        if (i >= 0) list[i] = fileOf(spec);
        else list.push(fileOf(spec));
        list.sort((a, b2) => a.id.localeCompare(b2.id));
      }
    } catch (e) {
      throw new Error(errorText(e), { cause: e });
    }
    await get().load(projectId);
    return saved;
  },
  async remove(projectId, id) {
    const b = bridge();
    try {
      if (b) await b.write('dashboards.files.remove', { projectId, id });
      else
        previewFiles.set(
          keyOf(projectId),
          preview(projectId).filter((f) => f.id !== id),
        );
    } catch (e) {
      throw new Error(errorText(e), { cause: e });
    }
    await get().load(projectId);
  },
  async copy(from, to, id) {
    const b = bridge();
    try {
      return b
        ? await b.write<DashboardCopied>('dashboards.files.copy', { from, to, dashboardId: id })
        : previewCopy(from, to, id);
    } catch (e) {
      throw new Error(errorText(e), { cause: e });
    }
  },
}));
