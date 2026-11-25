/**
 * Copying a dashboard between a project and Home (the app's dashboards, D18.9). A project's
 * sources reach its servers without naming a project; an app dashboard's sources each name the
 * project whose server they read. So a copy into Home names the project on every source, and a
 * copy into a project drops it again. A source of another project's server can't go into a
 * project, since a project dashboard reaches only that project's servers and the app's.
 *
 * A copy is a new dashboard: none of the source's confirmations come with it, so its calls wait
 * for you to confirm them where it lands.
 */
import { StruktError, type DashboardSpec } from '@strukt/shared';
import { z } from 'zod';

const Scope = z.string().min(1).max(64).nullable().default(null);
const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/, 'Not a dashboard id');

export const CopyDashboardInput = z.strictObject({
  /** The project it is in now; null or left out for Home. */
  from: Scope,
  /** The project to copy it into; null or left out for Home. */
  to: Scope,
  dashboardId: Id,
});

/** The files of both scopes: a project's `.strukt/dashboards/`, or Home's (null). */
export interface DashboardCopyFiles {
  get(projectId: string | null, id: string): DashboardSpec | null;
  ids(projectId: string | null): string[];
  save(projectId: string | null, spec: unknown): DashboardSpec;
}

export interface DashboardCopied {
  from: string | null;
  to: string | null;
  dashboardId: string;
  title: string;
  /** Where the file is: `.strukt/dashboards/<id>.json` in a repo, `dashboards/<id>.json` on this Mac. */
  path: string;
  /** Sources whose calls wait for you to confirm them. */
  sources: number;
}

/** `deploys`, or `deploys-2`, `deploys-3`… when that one is taken. */
export function freeDashboardId(id: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(id)) return id;
  for (let n = 2; ; n++) {
    const tail = `-${n}`;
    const next = `${id.slice(0, 48 - tail.length)}${tail}`;
    if (!used.has(next)) return next;
  }
}

/**
 * The spec as it reads in the other scope. Into Home every source names `from`; into a project
 * a source naming that project drops the name, and one naming another project is refused.
 */
export function remapForCopy(spec: DashboardSpec, from: string | null, to: string | null): DashboardSpec {
  if ((from === null) === (to === null))
    throw new StruktError('INVALID_INPUT', 'A dashboard copies between a project and Home.');
  const sources: DashboardSpec['sources'] = {};
  const elsewhere: string[] = [];
  for (const [id, source] of Object.entries(spec.sources)) {
    const { project, ...rest } = source;
    if (to === null) sources[id] = { ...rest, project: from! };
    else if (project === undefined || project === to) sources[id] = rest;
    else elsewhere.push(id);
  }
  if (elsewhere.length)
    throw new StruktError(
      'INVALID_INPUT',
      `${elsewhere.join(', ')} read${elsewhere.length === 1 ? 's' : ''} a server of another project. A project's dashboard reads only that project's servers and the app's.`,
      { details: { sources: elsewhere } },
    );
  return { ...structuredClone(spec), sources };
}

/**
 * The projects an app dashboard can be copied into: any, when its sources read only app-wide
 * servers; the one project its sources name; none when they name several.
 */
export function copyTargetsOf(spec: DashboardSpec): { any: true } | { only: string } | { none: true } {
  const named = new Set(
    Object.values(spec.sources)
      .map((s) => s.project)
      .filter((p): p is string => p !== undefined),
  );
  if (named.size === 0) return { any: true };
  if (named.size === 1) return { only: [...named][0]! };
  return { none: true };
}

export function createDashboardCopier(files: DashboardCopyFiles) {
  return {
    /** Copies a dashboard into the other scope under a free id. Its calls wait for your confirm there. */
    copy(input: z.input<typeof CopyDashboardInput>): DashboardCopied {
      const { from, to, dashboardId } = CopyDashboardInput.parse(input);
      const spec = files.get(from, dashboardId);
      if (!spec)
        throw new StruktError(
          'NOT_FOUND',
          `There is no dashboard called ${dashboardId} ${from === null ? 'in Home' : 'in that project'}.`,
        );
      const copy = remapForCopy(spec, from, to);
      copy.id = freeDashboardId(spec.id, files.ids(to));
      const saved = files.save(to, copy);
      return {
        from,
        to,
        dashboardId: saved.id,
        title: saved.title,
        path: to === null ? `dashboards/${saved.id}.json` : `.strukt/dashboards/${saved.id}.json`,
        sources: Object.keys(saved.sources).length,
      };
    },
  };
}
export type DashboardCopier = ReturnType<typeof createDashboardCopier>;
