import { DashboardSpecSchema, sortedJson, StruktError, type DashboardSpec } from '@strukt/shared';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type { DashboardFileEntry } from './dashboardFiles';

/**
 * Home's app dashboards (D18.9): specs that span projects, kept on this Mac in Strukt's data
 * folder as `<data>/dashboards/<id>.json`, never in a repo. Each is checked against the
 * dashboard spec; values, history and approvals stay in the database. Settings export carries
 * them to another Mac.
 */

/** The folder app dashboards live in, under Strukt's data folder. */
export const APP_DASHBOARDS_DIR = 'dashboards';

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_BYTES = 512_000;

/** Home's dashboards in a connected repo (ADR 0032): used instead of the data folder while connected. */
export interface SharedAppDashboards {
  connected(): boolean;
  list(): DashboardFileEntry[];
  get(id: string): DashboardSpec | null;
  save(spec: DashboardSpec): DashboardSpec;
  remove(id: string): void;
}

export function createAppDashboardFiles(deps: {
  dataDir?: string;
  shared?: () => SharedAppDashboards | null;
}) {
  /** The connected repo, while there is one. */
  const shared = () => {
    const s = deps.shared?.() ?? null;
    return s?.connected() ? s : null;
  };
  const dir = deps.dataDir ? path.join(deps.dataDir, APP_DASHBOARDS_DIR) : null;
  const rel = (id: string) => `${APP_DASHBOARDS_DIR}/${id}.json`;
  const folder = (): string => {
    if (!dir)
      throw new StruktError(
        'UNAVAILABLE',
        'App dashboards need Strukt’s data folder, and there is none here.',
      );
    return dir;
  };
  const read = (id: string): DashboardFileEntry => {
    const file = path.join(folder(), `${id}.json`);
    let raw: unknown;
    try {
      if (statSync(file).size > MAX_BYTES)
        return { id, path: rel(id), title: id, spec: null, problem: 'The file is too big for a dashboard.' };
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return { id, path: rel(id), title: id, spec: null, problem: 'Not valid JSON.' };
    }
    const title =
      raw && typeof raw === 'object' && typeof (raw as { title?: unknown }).title === 'string'
        ? (raw as { title: string }).title
        : id;
    const parsed = DashboardSpecSchema.safeParse(raw);
    if (!parsed.success)
      return {
        id,
        path: rel(id),
        title,
        spec: null,
        problem: parsed.error.issues[0]?.message ?? 'Not a valid dashboard.',
      };
    const spec = parsed.data as DashboardSpec;
    if (spec.id !== id)
      return {
        id,
        path: rel(id),
        title,
        spec: null,
        problem: `The file is ${id}.json but its id is ${spec.id}.`,
      };
    return { id, path: rel(id), title: spec.title, spec };
  };

  const local = {
    /** Every app dashboard on this Mac, each with its spec or why it can't be used. */
    list(): DashboardFileEntry[] {
      if (!dir || !existsSync(dir)) return [];
      return readdirSync(dir)
        .filter((n) => n.endsWith('.json') && ID.test(n.slice(0, -5)))
        .sort()
        .map((n) => read(n.slice(0, -5)));
    },

    /** One app dashboard's spec, or null when there is no valid file. */
    get(id: string): DashboardSpec | null {
      if (!ID.test(id) || !dir || !existsSync(path.join(dir, `${id}.json`))) return null;
      return read(id).spec;
    },

    /** Saves a spec after checking it, atomically. */
    save(spec: unknown): DashboardSpec {
      const parsed = DashboardSpecSchema.safeParse(spec);
      if (!parsed.success)
        throw new StruktError('INVALID_INPUT', parsed.error.issues[0]?.message ?? 'Not a valid dashboard.');
      const data = parsed.data as DashboardSpec;
      if (!ID.test(data.id))
        throw new StruktError('INVALID_INPUT', 'A dashboard id is lowercase letters, numbers and dashes.');
      const base = folder();
      mkdirSync(base, { recursive: true });
      const file = path.join(base, `${data.id}.json`);
      writeFileSync(`${file}.tmp`, `${JSON.stringify(sortedJson(data), null, 2)}\n`);
      renameSync(`${file}.tmp`, file);
      return data;
    },

    remove(id: string): void {
      if (!ID.test(id)) throw new StruktError('INVALID_INPUT', 'Not a dashboard id.');
      rmSync(path.join(folder(), `${id}.json`), { force: true });
    },
  };

  return {
    /** Home's dashboards: the connected repo's, else the ones in the data folder on this Mac. */
    list: (): DashboardFileEntry[] => (shared() ?? local).list(),
    get: (id: string): DashboardSpec | null => (shared() ?? local).get(id),
    /** Saves a spec after checking it. With a connected repo it waits on this Mac to be shared. */
    save(spec: unknown): DashboardSpec {
      const s = shared();
      if (!s) return local.save(spec);
      const parsed = DashboardSpecSchema.safeParse(spec);
      if (!parsed.success)
        throw new StruktError('INVALID_INPUT', parsed.error.issues[0]?.message ?? 'Not a valid dashboard.');
      const data = parsed.data as DashboardSpec;
      if (!ID.test(data.id))
        throw new StruktError('INVALID_INPUT', 'A dashboard id is lowercase letters, numbers and dashes.');
      return s.save(data);
    },
    remove(id: string): void {
      if (!ID.test(id)) throw new StruktError('INVALID_INPUT', 'Not a dashboard id.');
      (shared() ?? local).remove(id);
    },
    /** The dashboards in the data folder, whether or not a repo is connected. */
    local,
  };
}
export type AppDashboardFiles = ReturnType<typeof createAppDashboardFiles>;
