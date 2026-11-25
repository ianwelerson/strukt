/**
 * Get ready to travel (D16.4). For each active space, before you lose the connection:
 *
 * - **Ticket:** saves the ticket with its description, comments and relations to the space's
 *   notes (`.strukt/local/ticket.md`), so you and the agent can read it offline.
 * - **Dependencies:** checks they are installed and match the lockfile.
 * - **Base branch:** fetches it, so a rebase works offline.
 * - **Reference copies:** refreshes the environment's reference repos that are on this Mac.
 *
 * Each check reports ✓ or ✗ with what to do. Nothing is changed in the code.
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { Database, Space } from '@strukt/db';
import { GitError, hardenedGit } from '@strukt/git';
import type { ProviderRegistry, TrackerProvider, WorkItemDetail } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import type { EnvironmentsService } from '../environments';
import type { ProjectsService } from '../projects';
import type { SpacesService } from '../spaces';
import { writeFileSafely } from '../spaces/files';

export type PrepareCheck = 'ticket' | 'dependencies' | 'base' | 'references';

export interface PrepareItem {
  check: PrepareCheck;
  /** True ✓, false ✗, null when there is nothing to check (no ticket). */
  ok: boolean | null;
  text: string;
}

export interface PrepareReport {
  at: number;
  /** Every check passed (or had nothing to check). */
  ok: boolean;
  spaces: { spaceId: string; title: string; items: PrepareItem[] }[];
}

export interface PrepareDeps {
  database: Database;
  spaces: SpacesService;
  projects: ProjectsService;
  environments: EnvironmentsService;
  providers: ProviderRegistry;
  offline: () => boolean;
  now?: () => number;
}

/** Spaces that count as active: set up and not finished. */
const ACTIVE: Space['status'][] = ['ready', 'working', 'waiting', 'paused', 'in_review'];

/** Lockfiles and the file the package manager writes when it installs, newest wins. */
const LOCKS: { lock: string; marker: string; name: string }[] = [
  { lock: 'pnpm-lock.yaml', marker: 'node_modules/.modules.yaml', name: 'pnpm' },
  { lock: 'package-lock.json', marker: 'node_modules/.package-lock.json', name: 'npm' },
  { lock: 'yarn.lock', marker: 'node_modules/.yarn-state.yml', name: 'Yarn' },
  { lock: 'bun.lock', marker: 'node_modules', name: 'Bun' },
];

const mtime = (file: string) =>
  stat(file).then(
    (s) => s.mtimeMs,
    () => null,
  );

/** Whether a folder's JavaScript dependencies are installed and match its lockfile. */
export async function checkDependencies(cwd: string): Promise<PrepareItem> {
  if ((await mtime(path.join(cwd, 'package.json'))) === null)
    return { check: 'dependencies', ok: null, text: 'No package.json, so nothing to install.' };
  if ((await mtime(path.join(cwd, 'node_modules'))) === null)
    return {
      check: 'dependencies',
      ok: false,
      text: "Dependencies aren't installed. Run the project's setup before you go.",
    };
  for (const l of LOCKS) {
    const lock = await mtime(path.join(cwd, l.lock));
    if (lock === null) continue;
    const marker = await mtime(path.join(cwd, l.marker));
    if (marker === null || lock > marker + 1000)
      return {
        check: 'dependencies',
        ok: false,
        text: `${l.lock} changed after the last ${l.name} install. Run the setup again before you go.`,
      };
    return { check: 'dependencies', ok: true, text: `Installed and up to date with ${l.lock}.` };
  }
  return { check: 'dependencies', ok: true, text: 'Installed (no lockfile to compare with).' };
}

/** The ticket as Markdown, with what it relates to, for reading offline. */
export function ticketMarkdown(item: WorkItemDetail, savedAt: number): string {
  const ref = (r: { key: string; title?: string; url: string }) =>
    `${r.key}${r.title ? ` ${r.title}` : ''} (${r.url})`;
  const lines = [
    `# ${item.ref.key}: ${item.title}`,
    '',
    `Status: ${item.status.name}`,
    `Link: ${item.ref.url}`,
    `Saved for offline use: ${new Date(savedAt).toISOString()}`,
  ];
  if (item.estimate !== undefined) lines.push(`Estimate: ${item.estimate}`);
  if (item.labels.length) lines.push(`Labels: ${item.labels.join(', ')}`);
  if (item.parent) lines.push(`Parent: ${ref(item.parent)}`);
  if (item.blockedBy.length) lines.push(`Waits for: ${item.blockedBy.map(ref).join('; ')}`);
  if (item.children.length) lines.push(`Sub-items: ${item.children.map(ref).join('; ')}`);
  lines.push('', '## Description', '', item.description.trim() || 'No description.', '', '## Comments', '');
  if (!item.comments.length) lines.push('No comments.');
  for (const c of item.comments)
    lines.push(
      `### ${c.author}, ${c.createdAt.toISOString().slice(0, 16).replace('T', ' ')}`,
      '',
      c.body.trim(),
      '',
    );
  return `${lines.join('\n').trimEnd()}\n`;
}

export function createPrepare(deps: PrepareDeps) {
  const now = deps.now ?? Date.now;
  const { events } = deps.database;

  function trackerFor(space: Space): TrackerProvider | undefined {
    const key = space.ticket?.key;
    if (!key) return undefined;
    const own = space.ticket?.provider ? deps.providers.find('tracker', space.ticket.provider) : undefined;
    return own ?? deps.providers.all('tracker').find((t) => t.parseKey(key) === key);
  }

  async function ticket(space: Space): Promise<PrepareItem> {
    const key = space.ticket?.key;
    if (!key) return { check: 'ticket', ok: null, text: 'No ticket.' };
    const tracker = trackerFor(space);
    if (!tracker) return { check: 'ticket', ok: false, text: `Connect the tracker for ${key} to save it.` };
    try {
      const item = await tracker.getItem(key);
      await writeFileSafely(space.worktreePath!, '.strukt/local/ticket.md', ticketMarkdown(item, now()));
      const n = item.comments.length;
      return {
        check: 'ticket',
        ok: true,
        text: `Saved ${key} with ${n} comment${n === 1 ? '' : 's'} to .strukt/local/ticket.md.`,
      };
    } catch (e) {
      return { check: 'ticket', ok: false, text: `Couldn't save ${key}: ${message(e)}` };
    }
  }

  async function base(space: Space): Promise<PrepareItem> {
    const remote = deps.projects.summary(space.projectId).remoteUrl;
    if (!remote) return { check: 'base', ok: null, text: 'The repo has no remote.' };
    try {
      await hardenedGit(
        ['fetch', '--quiet', remote, `+refs/heads/${space.base}:refs/remotes/origin/${space.base}`],
        { cwd: space.worktreePath!, timeoutMs: 120_000 },
      );
      return { check: 'base', ok: true, text: `Fetched ${space.base}, so a rebase works offline.` };
    } catch (e) {
      return { check: 'base', ok: false, text: `Couldn't fetch ${space.base}: ${message(e)}` };
    }
  }

  async function references(space: Space): Promise<PrepareItem> {
    const env = space.environmentId ? deps.environments.get(space.environmentId) : undefined;
    const repos = env?.referenceRepos ?? [];
    if (!repos.length) return { check: 'references', ok: null, text: 'No reference repos.' };
    const missing: string[] = [];
    let fetched = 0;
    for (const repo of repos) {
      if (!path.isAbsolute(repo) || (await mtime(path.join(repo, '.git'))) === null) {
        missing.push(repo);
        continue;
      }
      try {
        await hardenedGit(['fetch', '--quiet', '--all', '--prune'], { cwd: repo, timeoutMs: 120_000 });
        fetched++;
      } catch {
        missing.push(repo);
      }
    }
    if (missing.length)
      return {
        check: 'references',
        ok: false,
        text: `${missing.length} of ${repos.length} reference repo${repos.length === 1 ? ' isn’t' : 's aren’t'} on this Mac or didn't refresh: ${missing.map((m) => path.basename(m)).join(', ')}.`,
      };
    return {
      check: 'references',
      ok: true,
      text: `Refreshed ${fetched} reference repo${fetched === 1 ? '' : 's'}.`,
    };
  }

  return {
    /** Runs every check for every active space. Needs the connection. */
    async run(): Promise<PrepareReport> {
      if (deps.offline())
        throw new StruktError(
          'UNAVAILABLE',
          "You're offline already. Get ready while you still have a connection.",
        );
      const active = deps.spaces.list({}).filter((s) => ACTIVE.includes(s.status) && s.worktreePath);
      const out: PrepareReport['spaces'] = [];
      for (const space of active) {
        const items = [
          await ticket(space),
          await checkDependencies(space.worktreePath!),
          await base(space),
          await references(space),
        ];
        out.push({ spaceId: space.id, title: space.title, items });
      }
      const report: PrepareReport = {
        at: now(),
        ok: out.every((s) => s.items.every((i) => i.ok !== false)),
        spaces: out,
      };
      events.append({ type: 'travel.prepared', data: report as never });
      return report;
    },

    /** The last report, if you got ready before. */
    last(): PrepareReport | null {
      const e = events.last(['travel.prepared']);
      return e ? (e.data as unknown as PrepareReport) : null;
    },
  };
}
export type PrepareService = ReturnType<typeof createPrepare>;

const message = (e: unknown) =>
  (e instanceof GitError ? e.message.split('\n')[0] : e instanceof Error ? e.message : String(e))!.replace(
    /\.?$/,
    '.',
  );
