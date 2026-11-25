/**
 * Where dashboard specs come from. The engine only reads them through `DashboardSpecSource`:
 * a project's `.strukt/dashboards/*.json` (D18.1), Home's app dashboards in Strukt's data folder
 * (D18.9), or memory in tests. Specs never hold fetched data; that stays in the database.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { safeParseDashboardSpec, type DashboardSpec, type DashboardSpecInput } from '@strukt/shared';

/** One dashboard a source knows: its spec, or why the file can't be used. */
export interface DashboardEntry {
  /** The project it belongs to; null for an app dashboard (Home). */
  projectId: string | null;
  id: string;
  spec: DashboardSpec | null;
  /** Why the spec can't be used, in plain words. */
  problem?: string;
}

export interface DashboardSpecSource {
  /** Every dashboard, or one project's (`null` for the app's). */
  list(projectId?: string | null): DashboardEntry[] | Promise<DashboardEntry[]>;
}

const problemOf = (error: { issues: { path: PropertyKey[]; message: string }[] }) =>
  error.issues
    .slice(0, 3)
    .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
    .join('; ');

/** Parses one spec value into an entry. */
export function entryOf(projectId: string | null, id: string, value: unknown): DashboardEntry {
  const parsed = safeParseDashboardSpec(value);
  if (!parsed.success) return { projectId, id, spec: null, problem: problemOf(parsed.error) };
  if (parsed.data.id !== id)
    return { projectId, id, spec: null, problem: `The file is ${id}.json but its id is ${parsed.data.id}.` };
  return { projectId, id, spec: parsed.data };
}

const inScope = (entry: DashboardEntry, projectId: string | null | undefined) =>
  projectId === undefined || entry.projectId === projectId;

/** Specs held in memory (tests, and specs a builder hands over before they are saved). */
export function memorySpecSource(
  initial: { projectId: string | null; spec: DashboardSpecInput | unknown }[] = [],
) {
  const entries = new Map<string, DashboardEntry>();
  const keyOf = (projectId: string | null, id: string) => `${projectId ?? ''}/${id}`;
  const source = {
    list(projectId?: string | null): DashboardEntry[] {
      return [...entries.values()].filter((e) => inScope(e, projectId));
    },
    set(projectId: string | null, spec: DashboardSpecInput | unknown): DashboardEntry {
      const id = String((spec as { id?: unknown })?.id ?? '');
      const entry = entryOf(projectId, id, spec);
      entries.set(keyOf(projectId, id), entry);
      return entry;
    },
    remove(projectId: string | null, id: string): void {
      entries.delete(keyOf(projectId, id));
    },
  };
  for (const e of initial) source.set(e.projectId, e.spec);
  return source;
}
export type MemorySpecSource = ReturnType<typeof memorySpecSource>;

/** Every `<id>.json` in each folder; a file that isn't a valid spec is listed with its problem. */
export function folderSpecSource(
  folders: () => { projectId: string | null; dir: string }[],
): DashboardSpecSource {
  return {
    list(projectId) {
      const out: DashboardEntry[] = [];
      for (const { projectId: owner, dir } of folders()) {
        if (projectId !== undefined && owner !== projectId) continue;
        let names: string[];
        try {
          names = readdirSync(dir).filter((n) => /^[a-z0-9][a-z0-9-]{0,47}\.json$/.test(n));
        } catch {
          continue;
        }
        for (const name of names.sort()) {
          const id = name.slice(0, -'.json'.length);
          const file = join(dir, name);
          try {
            if (statSync(file).size > 512_000) {
              out.push({ projectId: owner, id, spec: null, problem: 'The file is too big for a dashboard.' });
              continue;
            }
            out.push(entryOf(owner, id, JSON.parse(readFileSync(file, 'utf8'))));
          } catch {
            out.push({ projectId: owner, id, spec: null, problem: "The file isn't valid JSON." });
          }
        }
      }
      return out;
    },
  };
}

/**
 * The daemon's source: each project's `.strukt/dashboards/*.json` through the project's
 * dashboard files (D18.1), and the app's own dashboards (Home, D18.9) from another source.
 */
export function projectSpecSource(deps: {
  files: { list(projectId: string): { id: string; spec: DashboardSpec | null; problem?: string }[] };
  projectIds: () => string[];
  app?: DashboardSpecSource;
}): DashboardSpecSource {
  return {
    async list(projectId) {
      const out: DashboardEntry[] = [];
      if (projectId === undefined || projectId === null) out.push(...((await deps.app?.list(null)) ?? []));
      const ids = projectId ? [projectId] : projectId === null ? [] : deps.projectIds();
      for (const id of ids) {
        let files: ReturnType<typeof deps.files.list>;
        try {
          files = deps.files.list(id);
        } catch {
          continue;
        }
        for (const f of files)
          out.push({ projectId: id, id: f.id, spec: f.spec, ...(f.problem ? { problem: f.problem } : {}) });
      }
      return out;
    },
  };
}
