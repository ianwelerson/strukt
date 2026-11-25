/**
 * Which server a source reads, for both scopes. A project's dashboard names a server by id. An
 * app dashboard (Home, D18.9) reads app-wide servers and every project's own servers, so a
 * source also names the project (`project`), and the engine reaches the server through it.
 */
import type { DashboardSource, DashboardSpec } from '@strukt/shared/browser';
import type { DashboardServer } from './types';

/** A server as one source names it. */
export interface ServerRef {
  server: string;
  project?: string;
}

/** One `<select>` value per server and project (`project|server`, or the bare id); ids never hold a `|`. */
export const serverKey = (ref: ServerRef) => (ref.project ? `${ref.project}|${ref.server}` : ref.server);
export function parseServerKey(key: string): ServerRef | null {
  const i = key.indexOf('|');
  if (i < 0) return key ? { server: key } : null;
  const project = key.slice(0, i);
  const server = key.slice(i + 1);
  if (!server) return null;
  return project ? { server, project } : { server };
}

/** The same server, in the same project. */
export const sameServer = (s: DashboardServer, ref: ServerRef) =>
  s.id === ref.server && (s.project ?? '') === (ref.project ?? '');

/** A source with this server picked: the project set, or dropped for an app-wide one. */
export function withServer<T extends Partial<DashboardSource>>(source: T, ref: ServerRef): T {
  const { project: _drop, ...rest } = source;
  return { ...rest, server: ref.server, ...(ref.project ? { project: ref.project } : {}) } as T;
}

export interface ServerGroup {
  /** "App-wide", a project's name, or null when nothing is grouped (a project's dashboard). */
  label: string | null;
  servers: DashboardServer[];
}

/**
 * The picker's groups: app-wide servers first, then each project's own, by project name. Only
 * usable servers, plus the one a source already names so it still shows.
 */
export function groupServers(servers: DashboardServer[], current?: ServerRef | null): ServerGroup[] {
  const shown = servers.filter((s) => s.usable || (current && sameServer(s, current)));
  if (!shown.some((s) => s.project)) return [{ label: null, servers: shown }];
  const app = shown.filter((s) => !s.project);
  const byProject = new Map<string, DashboardServer[]>();
  for (const s of shown.filter((x) => x.project)) {
    const name = s.projectName ?? s.project!;
    byProject.set(name, [...(byProject.get(name) ?? []), s]);
  }
  const groups: ServerGroup[] = app.length ? [{ label: 'App-wide', servers: app }] : [];
  for (const name of [...byProject.keys()].sort((a, b) => a.localeCompare(b)))
    groups.push({ label: name, servers: byProject.get(name)! });
  return groups;
}

/** "Vercel in web", "Tickets, app-wide", or a project dashboard's plain server name. */
export function serverLabel(servers: DashboardServer[] | null, ref: ServerRef): string {
  const s = servers?.find((x) => sameServer(x, ref)) ?? servers?.find((x) => x.id === ref.server);
  const name = s?.displayName ?? ref.server;
  if (ref.project) return `${name} in ${s?.projectName ?? ref.project}`;
  return servers?.some((x) => x.project) ? `${name}, app-wide` : name;
}

/** Every server a dashboard reads, once per project. */
export function sourceServers(spec: DashboardSpec): ServerRef[] {
  const seen = new Map<string, ServerRef>();
  for (const s of Object.values(spec.sources)) {
    const ref: ServerRef = s.project ? { server: s.server, project: s.project } : { server: s.server };
    seen.set(serverKey(ref), ref);
  }
  return [...seen.values()];
}
