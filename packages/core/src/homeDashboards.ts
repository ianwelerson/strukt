import {
  eq,
  homeDashboardChanges,
  homeDashboardRepo,
  type Database,
  type HomeChangeState,
  type Json,
} from '@strukt/db';
import {
  branchExists,
  cleanGitEnv,
  commitFilesOnBranch,
  commitFilesToNewBranch,
  git,
  GitError,
  resolveRef,
  type CommitFile,
} from '@strukt/git';
import type { CodeHostProvider, ProviderRegistry, RepoRef } from '@strukt/providers';
import {
  contentHash,
  DashboardSpecSchema,
  isPlainObject,
  looksLikeSecret,
  sortedJson,
  struktFileProblem,
  StruktError,
  type DashboardSpec,
} from '@strukt/shared';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { DashboardFileEntry } from './dashboardFiles';
import { gitAuthArgs } from './projects/run';

/**
 * Home's dashboards shared in a repo (ADR 0032). You connect one repo for the whole team. Strukt
 * clones it into its data folder (never inside a project) and keeps it fetched. Home's dashboards
 * are then the default branch's `dashboards/<id>.json`, in the same spec format, with
 * `projects.json` naming each project by repo and app folder so every Mac maps it to its own.
 *
 * A change you save stays on this Mac until you confirm sharing it. Then Strukt commits it on a
 * branch and opens a draft PR through the code host provider. It never merges, approves or marks
 * a PR ready. Your change goes once the default branch has it. Without a connected repo, Home's
 * dashboards stay in Strukt's data folder as before.
 */

/** Where the clone lives, under Strukt's data folder. */
export const HOME_DASHBOARDS_REPO_DIR = 'home-dashboards';
/** The folder of specs inside the repo. */
export const SHARED_DASHBOARDS_DIR = 'dashboards';
/** The file that names each project by repo and app folder. */
export const SHARED_PROJECTS_FILE = 'projects.json';

const ROW = 'home';
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_BYTES = 512_000;
const BRANCH_PREFIX = 'strukt/dashboards/';

export const ConnectHomeRepoInput = z
  .object({
    /** A link to the repo, its git address or `owner/name`. */
    repo: z.string().trim().min(3).max(500),
    /** Create it first, empty. */
    create: z
      .object({ private: z.boolean(), description: z.string().trim().max(350).optional() })
      .strict()
      .optional(),
    /** You saw where it is cloned and what happens, and said yes. */
    confirmed: z.literal(true),
  })
  .strict();
export const HomeDashboardInput = z
  .object({ dashboardId: z.string().regex(ID, 'Not a dashboard id'), confirmed: z.literal(true) })
  .strict();
export const ResolveHomeChangeInput = z
  .object({
    dashboardId: z.string().regex(ID, 'Not a dashboard id'),
    /** `mine`: keep your change on top of the default branch. `main`: drop it, take the branch's. */
    keep: z.enum(['mine', 'main']),
    confirmed: z.literal(true),
  })
  .strict();
export const DisconnectHomeRepoInput = z.object({ confirmed: z.literal(true) }).strict();

/** Your change to one shared dashboard, as Home shows it. */
export interface HomeChangeView {
  dashboardId: string;
  title: string;
  kind: 'added' | 'changed' | 'removed';
  /**
   * `local`: only on this Mac. `in_review`: in a draft PR. `conflict`: the default branch changed
   * it too. `closed`: its PR was closed without merging. `failed`: sharing it failed.
   */
  state: HomeChangeState;
  branch: string | null;
  pr: { number: number; url: string } | null;
  error: string | null;
  updatedAt: number;
}

export interface HomeRepoStatus {
  connected: boolean;
  repo: {
    provider: string;
    hostName: string;
    owner: string;
    name: string;
    url: string;
    defaultBranch: string;
  } | null;
  /** The clone, in Strukt's data folder. */
  path: string | null;
  headSha: string | null;
  fetchedAt: number | null;
  fetchError: string | null;
  changes: HomeChangeView[];
}

/** One project as the shared repo names it. */
interface SharedProject {
  repo: string;
  app: string;
}
interface ProjectsFile {
  version: 1;
  projects: Record<string, SharedProject>;
}

export interface HomeDashboardsDeps {
  database: Database;
  dataDir?: string;
  providers: ProviderRegistry;
  projects: {
    list(): { id: string; repoPath: string; appPath: string; remoteUrl: string | null }[];
  };
  /** Offline: fetches and shares wait. */
  offline?: () => boolean;
  now?: () => number;
}

const textOf = (value: unknown) => `${JSON.stringify(sortedJson(value), null, 2)}\n`;

/** A string anywhere in the spec that looks like a key or token. */
function secretIn(value: unknown, at: string): string | null {
  if (typeof value === 'string')
    return [value, ...value.split(/[\s"'`,;:()<>[\]{}|]+/)].some((w) => w && looksLikeSecret(w))
      ? at || 'a value'
      : null;
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) {
      const hit = secretIn(v, `${at}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (isPlainObject(value))
    for (const [k, v] of Object.entries(value)) {
      const hit = secretIn(v, at ? `${at}.${k}` : k);
      if (hit) return hit;
    }
  return null;
}

/** Why git failed, from its message, in words you can act on. */
function gitProblem(error: unknown, host: string, slug: string): string {
  const text =
    error instanceof GitError ? error.stderr : error instanceof Error ? error.message : String(error);
  if (/could not resolve host|unable to access.*(timed out|resolve)|network is unreachable/i.test(text))
    return `Can't reach ${host}. Strukt tries again on its next fetch.`;
  if (
    /authentication failed|could not read (username|password)|terminal prompts disabled|permission denied|403/i.test(
      text,
    )
  )
    return `${host} refused the sign-in for ${slug}. Sign in to ${host} with write access to it.`;
  if (/not found|does not exist|repository .* not found/i.test(text))
    return `${host} has no repo ${slug} that you can reach.`;
  if (/user\.(name|email)|identity|tell me who you are/i.test(text))
    return 'git needs your name and email to commit. Run git config --global user.name and user.email, then try again.';
  if (/non-fast-forward|rejected|fetch first/i.test(text))
    return `${slug} has newer commits on this branch. Fetch, then try again.`;
  return `git stopped: ${text.trim().split('\n').at(-1) ?? 'it failed'}`;
}

export function createHomeDashboards(deps: HomeDashboardsDeps) {
  const { db } = deps.database;
  const now = deps.now ?? Date.now;
  const dir = deps.dataDir ? path.join(deps.dataDir, HOME_DASHBOARDS_REPO_DIR) : null;
  /** Fetch and share one at a time: they move the same refs. */
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };

  const row = () => db.select().from(homeDashboardRepo).where(eq(homeDashboardRepo.id, ROW)).get() ?? null;
  const changeRows = () => db.select().from(homeDashboardChanges).all();
  const changeRow = (id: string) =>
    db.select().from(homeDashboardChanges).where(eq(homeDashboardChanges.dashboardId, id)).get() ?? null;
  const setChange = (id: string, patch: Partial<typeof homeDashboardChanges.$inferInsert>) =>
    db
      .update(homeDashboardChanges)
      .set({ ...patch, updatedAt: now() })
      .where(eq(homeDashboardChanges.dashboardId, id))
      .run();
  const dropChange = (id: string) =>
    db.delete(homeDashboardChanges).where(eq(homeDashboardChanges.dashboardId, id)).run();

  const folder = (): string => {
    if (!dir)
      throw new StruktError(
        'UNAVAILABLE',
        'Shared dashboards need Strukt’s data folder, and there is none here.',
      );
    return dir;
  };
  const connectedRow = () => {
    const r = row();
    if (!r || !dir || !existsSync(path.join(dir, '.git')))
      throw new StruktError('NOT_FOUND', 'No repo is connected for Home’s dashboards.');
    return r;
  };

  // ---- the code host ----

  const hostById = (id: string): CodeHostProvider => deps.providers.get('code_host', id);
  function resolveRepo(text: string): { host: CodeHostProvider; repo: RepoRef } {
    const t = text.trim();
    const web = /^(https?:\/\/[^/]+\/[^/]+\/[^/?#]+)/i.exec(t);
    for (const candidate of [t, ...(web ? [web[1]!.replace(/\.git$/, '')] : [])]) {
      const found = deps.providers.codeHostFor(candidate);
      if (found) return { host: hostById(found.provider), repo: found.repo };
    }
    const short = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/.exec(t);
    if (short && !short[2]!.endsWith('.git')) {
      const hosts = deps.providers
        .list('code_host')
        .map((m) => hostById(m.id))
        .filter((h) => h.capabilities.has('repos') || h.capabilities.has('createPr'));
      const host = hosts.find((h) => h.id === 'github') ?? hosts[0];
      if (!host)
        throw new StruktError(
          'UNAVAILABLE',
          'No code host is set up. Connect one in Settings › Connections.',
        );
      return { host, repo: { host: host.id, owner: short[1]!, name: short[2]! } };
    }
    throw new StruktError(
      'INVALID_INPUT',
      'Paste a repo link, like https://github.com/owner/name, or owner/name.',
    );
  }
  const repoOf = (r: NonNullable<ReturnType<typeof row>>): RepoRef => ({
    host: r.provider,
    owner: r.owner,
    name: r.name,
  });
  const slugOf = (r: { owner: string; name: string }) => `${r.owner}/${r.name}`;

  /** git with the host's sign-in handed over through the environment, never written down. */
  async function remoteGit(args: string[], cwd: string, host: CodeHostProvider): Promise<string> {
    const auth = await host.gitAuth?.().catch(() => null);
    const sign = gitAuthArgs(auth);
    return git([...sign.args, ...args], { cwd, env: { ...cleanGitEnv(), ...sign.env }, timeoutMs: 120_000 });
  }

  // ---- projects by repo and app folder ----

  /** A project's repo as the shared file names it: owner/name on its code host, else its folder. */
  const repoIdOf = (p: { repoPath: string; remoteUrl: string | null }) => {
    const ref = deps.providers.codeHostFor(p.remoteUrl)?.repo;
    return ref ? slugOf(ref).toLowerCase() : path.basename(p.repoPath).toLowerCase();
  };
  const sameProject = (
    a: SharedProject,
    p: { repoPath: string; remoteUrl: string | null; appPath: string },
  ) =>
    (a.repo.toLowerCase() === repoIdOf(p) ||
      a.repo.toLowerCase() === path.basename(p.repoPath).toLowerCase()) &&
    a.app === p.appPath;

  function readProjects(root: string): ProjectsFile {
    try {
      const v: unknown = JSON.parse(readFileSync(path.join(root, SHARED_PROJECTS_FILE), 'utf8'));
      if (isPlainObject(v) && isPlainObject(v.projects)) {
        const projects: Record<string, SharedProject> = {};
        for (const [k, p] of Object.entries(v.projects))
          if (KEY.test(k) && isPlainObject(p) && typeof p.repo === 'string' && typeof p.app === 'string')
            projects[k] = { repo: p.repo, app: p.app };
        return { version: 1, projects };
      }
    } catch {
      // No file yet: no projects named.
    }
    return { version: 1, projects: {} };
  }

  /** A spec from the repo, with each project key swapped for this Mac's project. */
  function toLocal(spec: DashboardSpec, file: ProjectsFile): DashboardSpec {
    const local = deps.projects.list();
    const sources: DashboardSpec['sources'] = {};
    for (const [k, s] of Object.entries(spec.sources)) {
      const named = s.project ? file.projects[s.project] : undefined;
      const here = named ? local.find((p) => sameProject(named, p)) : undefined;
      // A project this Mac doesn't have keeps the repo's key: its server then reads as missing.
      sources[k] = here ? { ...s, project: here.id } : s;
    }
    return { ...spec, sources };
  }

  /** A spec as it goes in the repo: each project named by repo and app folder. */
  function toShared(spec: DashboardSpec, file: ProjectsFile): { spec: DashboardSpec; file: ProjectsFile } {
    const local = new Map(deps.projects.list().map((p) => [p.id, p]));
    const projects = { ...file.projects };
    const sources: DashboardSpec['sources'] = {};
    for (const [k, s] of Object.entries(spec.sources)) {
      const p = s.project ? local.get(s.project) : undefined;
      if (!p) {
        sources[k] = s;
        continue;
      }
      let key = Object.entries(projects).find(([, v]) => sameProject(v, p))?.[0];
      if (!key) {
        const base =
          `${repoIdOf(p).split('/').at(-1)}${p.appPath === '.' ? '' : `-${path.basename(p.appPath)}`}`
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')
            .replace(/^[^a-z0-9]+/, '')
            .slice(0, 56) || 'project';
        key = base;
        for (let n = 2; projects[key]; n++) key = `${base}-${n}`;
        projects[key] = { repo: repoIdOf(p), app: p.appPath };
      }
      sources[k] = { ...s, project: key };
    }
    return { spec: { ...spec, sources }, file: { version: 1, projects } };
  }

  // ---- the default branch's files ----

  const rel = (id: string) => `${SHARED_DASHBOARDS_DIR}/${id}.json`;
  function mainText(id: string): string | null {
    if (!dir) return null;
    const file = path.join(dir, rel(id));
    try {
      if (statSync(file).size > MAX_BYTES) return null;
      return readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  }
  function mainEntry(id: string, file: ProjectsFile): DashboardFileEntry {
    const at = rel(id);
    const text = mainText(id);
    let raw: unknown;
    try {
      raw = JSON.parse(text ?? '');
    } catch {
      return { id, path: at, title: id, spec: null, problem: 'Not valid JSON.' };
    }
    const title = isPlainObject(raw) && typeof raw.title === 'string' ? raw.title : id;
    const parsed = DashboardSpecSchema.safeParse(raw);
    if (!parsed.success)
      return {
        id,
        path: at,
        title,
        spec: null,
        problem: parsed.error.issues[0]?.message ?? 'Not a valid dashboard.',
      };
    const spec = parsed.data as DashboardSpec;
    if (spec.id !== id)
      return { id, path: at, title, spec: null, problem: `The file is ${id}.json but its id is ${spec.id}.` };
    return { id, path: at, title: spec.title, spec: toLocal(spec, file) };
  }
  const mainIds = (): string[] => {
    if (!dir) return [];
    try {
      return readdirSync(path.join(dir, SHARED_DASHBOARDS_DIR))
        .filter((n) => n.endsWith('.json') && ID.test(n.slice(0, -5)))
        .map((n) => n.slice(0, -5));
    } catch {
      return [];
    }
  };
  /** Your change as the repo would hold it, to compare with the default branch's file. */
  const sharedText = (spec: DashboardSpec | null, file: ProjectsFile) =>
    spec ? textOf(toShared(spec, file).spec) : null;
  const specOfRow = (r: typeof homeDashboardChanges.$inferSelect): DashboardSpec | null => {
    if (!r.spec) return null;
    const parsed = DashboardSpecSchema.safeParse(r.spec);
    return parsed.success ? (parsed.data as DashboardSpec) : null;
  };

  const viewOf = (r: typeof homeDashboardChanges.$inferSelect): HomeChangeView => ({
    dashboardId: r.dashboardId,
    title: r.title,
    kind: !r.spec ? 'removed' : r.baseHash === null ? 'added' : 'changed',
    state: r.state,
    branch: r.branch,
    pr: r.prNumber && r.prUrl ? { number: r.prNumber, url: r.prUrl } : null,
    error: r.error,
    updatedAt: r.updatedAt,
  });

  /**
   * Lines your changes up with the default branch: one it has now goes, one it changed too is a
   * conflict, and one whose PR was merged or closed says so.
   */
  async function reconcile(host: CodeHostProvider | null, repo: RepoRef | null): Promise<void> {
    if (!dir) return;
    const file = readProjects(dir);
    for (const r of changeRows()) {
      const main = mainText(r.dashboardId);
      if ((sharedText(specOfRow(r), file) ?? null) === main) {
        dropChange(r.dashboardId);
        continue;
      }
      let prState: 'open' | 'closed' | 'merged' | null = null;
      if (host && repo && r.prNumber)
        prState = await host
          .prStatus(repo, r.prNumber)
          .then((p) => p.state)
          .catch(() => null);
      if (prState === 'merged') {
        // Merged, and the default branch has moved on since: the branch is the truth now.
        dropChange(r.dashboardId);
        continue;
      }
      const mainHash = main === null ? null : contentHash(main);
      if (mainHash !== r.baseHash) {
        if (r.state !== 'conflict') setChange(r.dashboardId, { state: 'conflict', error: null });
        continue;
      }
      if (prState === 'closed' && r.state === 'in_review') setChange(r.dashboardId, { state: 'closed' });
    }
  }

  async function freeBranch(root: string, id: string): Promise<string> {
    const name = `${BRANCH_PREFIX}${id}`;
    const taken = async (b: string) =>
      (await branchExists(root, b)) || Boolean(await resolveRef(root, `refs/remotes/origin/${b}`));
    if (!(await taken(name))) return name;
    for (let i = 2; i < 100; i++) if (!(await taken(`${name}-${i}`))) return `${name}-${i}`;
    throw new StruktError('CONFLICT', `Too many branches for ${id}. Delete merged ones on the code host.`);
  }

  async function doFetch(): Promise<{ moved: boolean }> {
    const r = connectedRow();
    const root = folder();
    const host = hostById(r.provider);
    const before = r.headSha;
    try {
      await remoteGit(['fetch', '--quiet', '--prune', 'origin'], root, host);
    } catch (error) {
      db.update(homeDashboardRepo)
        .set({ fetchError: gitProblem(error, host.displayName, slugOf(r)) })
        .where(eq(homeDashboardRepo.id, ROW))
        .run();
      return { moved: false };
    }
    const tip = await resolveRef(root, `refs/remotes/origin/${r.defaultBranch}`);
    if (tip) {
      // The clone is Strukt's own: nothing else writes in it, so it simply follows the branch.
      await git(['checkout', '--quiet', '-B', r.defaultBranch, tip], { cwd: root });
      await git(['reset', '--quiet', '--hard', tip], { cwd: root });
      await git(['clean', '-fdq'], { cwd: root });
    }
    db.update(homeDashboardRepo)
      .set({ headSha: tip ?? null, fetchedAt: now(), fetchError: null })
      .where(eq(homeDashboardRepo.id, ROW))
      .run();
    await reconcile(host, repoOf(r));
    const moved = Boolean(tip && tip !== before);
    if (moved)
      deps.database.events.append({
        type: 'home_dashboards.fetched',
        data: { from: before ?? null, to: tip ?? null },
      });
    return { moved };
  }

  const service = {
    /** Whether Home's dashboards come from a connected repo now. */
    connected(): boolean {
      return Boolean(row() && dir && existsSync(path.join(dir, '.git')));
    },

    status(): HomeRepoStatus {
      const r = row();
      const connected = service.connected();
      let hostName = r?.provider ?? '';
      if (r)
        try {
          hostName = hostById(r.provider).displayName;
        } catch {
          // The host provider is gone: its id names it.
        }
      return {
        connected,
        repo: r
          ? {
              provider: r.provider,
              hostName,
              owner: r.owner,
              name: r.name,
              url: r.url,
              defaultBranch: r.defaultBranch,
            }
          : null,
        path: connected ? dir : null,
        headSha: r?.headSha ?? null,
        fetchedAt: r?.fetchedAt ?? null,
        fetchError: r?.fetchError ?? null,
        changes: connected
          ? changeRows()
              .map(viewOf)
              .sort((a, b) => a.dashboardId.localeCompare(b.dashboardId))
          : [],
      };
    },

    /** Home's dashboards: the default branch's, with your changes on top. */
    list(): DashboardFileEntry[] {
      const file = dir ? readProjects(dir) : { version: 1 as const, projects: {} };
      const changes = new Map(changeRows().map((r) => [r.dashboardId, r]));
      const ids = new Set([...mainIds(), ...changes.keys()]);
      const out: DashboardFileEntry[] = [];
      for (const id of [...ids].sort()) {
        const c = changes.get(id);
        if (c && !c.spec) continue;
        const entry: DashboardFileEntry = c
          ? (() => {
              const spec = specOfRow(c);
              return spec
                ? { id, path: rel(id), title: spec.title, spec }
                : { id, path: rel(id), title: c.title, spec: null, problem: 'Not a valid dashboard.' };
            })()
          : mainEntry(id, file);
        if (c) entry.change = viewOf(c);
        out.push(entry);
      }
      return out;
    },

    get(id: string): DashboardSpec | null {
      if (!ID.test(id)) return null;
      return service.list().find((e) => e.id === id)?.spec ?? null;
    },

    /** Keeps your change on this Mac, waiting for you to share it. */
    save(spec: DashboardSpec): DashboardSpec {
      connectedRow();
      const file = readProjects(folder());
      const main = mainText(spec.id);
      const before = changeRow(spec.id);
      if (sharedText(spec, file) === main) {
        // The same as the default branch: nothing to share. An open PR stays as it is.
        if (before && !before.prNumber) dropChange(spec.id);
        else if (before)
          setChange(spec.id, {
            spec: spec as unknown as Record<string, Json>,
            title: spec.title,
            state: 'local',
          });
        return spec;
      }
      const value = spec as unknown as Record<string, Json>;
      if (before)
        setChange(spec.id, {
          spec: value,
          title: spec.title,
          // A change in review is shared again on top of its branch; a conflict stays one.
          state: before.state === 'conflict' ? 'conflict' : 'local',
          error: null,
        });
      else
        db.insert(homeDashboardChanges)
          .values({
            dashboardId: spec.id,
            title: spec.title,
            spec: value,
            baseHash: main === null ? null : contentHash(main),
            state: 'local',
            updatedAt: now(),
          })
          .run();
      return spec;
    },

    /** Deleting a shared dashboard is a change too; one only on this Mac just goes. */
    remove(id: string): void {
      connectedRow();
      const main = mainText(id);
      const before = changeRow(id);
      if (main === null) {
        if (before) dropChange(id);
        return;
      }
      const title = before?.title ?? mainEntry(id, readProjects(folder())).title;
      if (before)
        setChange(id, { spec: null, title, state: before.state === 'conflict' ? 'conflict' : 'local' });
      else
        db.insert(homeDashboardChanges)
          .values({
            dashboardId: id,
            title,
            spec: null,
            baseHash: contentHash(main),
            state: 'local',
            updatedAt: now(),
          })
          .run();
    },

    /**
     * Connects a repo for Home's dashboards: picked or created on the code host, cloned into
     * Strukt's data folder. An empty repo gets a first commit with a README, so PRs have a base.
     * Your dashboards on this Mac become changes waiting to be shared.
     */
    async connect(
      input: z.input<typeof ConnectHomeRepoInput>,
      local: { list(): DashboardFileEntry[] } = { list: () => [] },
    ): Promise<HomeRepoStatus> {
      const data = ConnectHomeRepoInput.parse(input);
      if (deps.offline?.())
        throw new StruktError('UNAVAILABLE', 'You’re offline. Connect the repo once you’re back online.');
      const root = folder();
      if (service.connected())
        throw new StruktError('CONFLICT', 'A repo is already connected. Disconnect it first.');
      const { host, repo } = resolveRepo(data.repo);
      let info = data.create
        ? await (async () => {
            if (!host.createRepo)
              throw new StruktError('UNAVAILABLE', `${host.displayName} can't create repos from Strukt.`);
            return host.createRepo({
              owner: repo.owner,
              name: repo.name,
              private: data.create!.private,
              ...(data.create!.description ? { description: data.create!.description } : {}),
            });
          })()
        : await host.repoInfo(repo);
      if (!info.cloneUrl && !host.cloneUrl) info = { ...info, ...(await host.repoInfo(repo)) };
      const url = (await host.cloneUrl?.(repo)) ?? info.cloneUrl;
      if (!url || url.startsWith('-'))
        throw new StruktError(
          'UNAVAILABLE',
          `${host.displayName} gives no address to clone ${slugOf(repo)} from.`,
        );
      rmSync(root, { recursive: true, force: true });
      mkdirSync(path.dirname(root), { recursive: true });
      try {
        await remoteGit(['clone', '--quiet', '--', url, root], path.dirname(root), host);
      } catch (error) {
        rmSync(root, { recursive: true, force: true });
        throw new StruktError('UNAVAILABLE', gitProblem(error, host.displayName, slugOf(repo)));
      }
      const branch = info.defaultBranch || 'main';
      // An empty repo: one first commit on its default branch, so a PR has something to go into.
      if (!(await resolveRef(root, `refs/remotes/origin/${branch}`))) {
        try {
          await git(['checkout', '--quiet', '--orphan', branch], { cwd: root });
          const readme = `# Home dashboards\n\nDashboards for Strukt's Home, shared by the team. Each is \`dashboards/<id>.json\`. \`projects.json\` names each project by repo and app folder.\n\nChanges come as draft PRs. Fetched values, approvals and each person's range and filter stay on their Mac.\n`;
          const sha = await commitTreeOnEmpty(root, [
            { path: 'README.md', content: readme },
            { path: SHARED_PROJECTS_FILE, content: textOf({ version: 1, projects: {} }) },
          ]);
          await git(['update-ref', `refs/heads/${branch}`, sha], { cwd: root });
          await git(['reset', '--quiet', '--hard', sha], { cwd: root });
          await remoteGit(['push', '--quiet', 'origin', `${branch}:${branch}`], root, host);
          await git(['fetch', '--quiet', 'origin'], { cwd: root }).catch(() => '');
        } catch (error) {
          rmSync(root, { recursive: true, force: true });
          throw new StruktError('UNAVAILABLE', gitProblem(error, host.displayName, slugOf(repo)));
        }
      }
      const head = await resolveRef(root, `refs/remotes/origin/${branch}`);
      deps.database.transaction(() => {
        db.delete(homeDashboardRepo).run();
        db.delete(homeDashboardChanges).run();
        db.insert(homeDashboardRepo)
          .values({
            id: ROW,
            provider: host.id,
            owner: info.owner ?? repo.owner,
            name: info.name ?? repo.name,
            url: info.url,
            defaultBranch: branch,
            headSha: head ?? null,
            fetchedAt: now(),
            fetchError: null,
            connectedAt: now(),
          })
          .run();
      });
      // Your dashboards on this Mac that the repo doesn't have wait for you to share them.
      const inRepo = new Set(mainIds());
      for (const f of local.list()) if (f.spec && !inRepo.has(f.id)) service.save(f.spec);
      deps.database.events.append({
        type: 'home_dashboards.connected',
        data: { provider: host.id, repo: slugOf(repo) },
      });
      return service.status();
    },

    /** Home goes back to the dashboards in Strukt's data folder; the clone is removed. */
    disconnect(input: z.input<typeof DisconnectHomeRepoInput>): HomeRepoStatus {
      DisconnectHomeRepoInput.parse(input);
      const r = row();
      deps.database.transaction(() => {
        db.delete(homeDashboardChanges).run();
        db.delete(homeDashboardRepo).run();
      });
      if (dir) rmSync(dir, { recursive: true, force: true });
      if (r) deps.database.events.append({ type: 'home_dashboards.disconnected', data: { repo: slugOf(r) } });
      return service.status();
    },

    /** Fetches the repo; Home's dashboards follow its default branch. */
    fetch(): Promise<{ moved: boolean; status: HomeRepoStatus }> {
      return serial(async () => {
        if (!service.connected() || deps.offline?.()) return { moved: false, status: service.status() };
        const out = await doFetch();
        return { ...out, status: service.status() };
      });
    },

    /**
     * You confirmed sharing a change: Strukt commits it on its own branch and opens a draft PR.
     * A change already in review gets one more commit on its branch, and its PR shows it. Never
     * merges, approves or marks the PR ready.
     */
    share(input: z.input<typeof HomeDashboardInput>): Promise<HomeChangeView> {
      const { dashboardId } = HomeDashboardInput.parse(input);
      return serial(async () => {
        const r = connectedRow();
        const root = folder();
        const host = hostById(r.provider);
        const repo = repoOf(r);
        if (deps.offline?.())
          throw new StruktError('UNAVAILABLE', 'You’re offline. Share it once you’re back online.');
        const c = changeRow(dashboardId);
        if (!c)
          throw new StruktError(
            'NOT_FOUND',
            'Nothing to share: the repo already has this dashboard as it is.',
          );
        if (c.state === 'conflict')
          throw new StruktError(
            'CONFLICT',
            `${c.title} changed on ${r.defaultBranch} too. Keep yours or take theirs first.`,
          );
        const spec = specOfRow(c);
        if (c.spec && !spec) throw new StruktError('INVALID_INPUT', `${c.title} isn’t a valid dashboard.`);
        const file = readProjects(root);
        const shared = spec ? toShared(spec, file) : { spec: null, file };
        const text = shared.spec ? textOf(shared.spec) : null;
        if (text !== null) {
          // Nothing that is runtime data or looks like a key ever goes in the repo.
          const problem = struktFileProblem(rel(dashboardId), text);
          if (problem)
            throw new StruktError('INVALID_INPUT', `${c.title} can’t be shared: ${problem.reason}`);
          const secret = secretIn(shared.spec, '');
          if (secret)
            throw new StruktError(
              'INVALID_INPUT',
              `${c.title} can’t be shared: ${secret} looks like a key or token. Keys stay in each Mac’s Keychain.`,
            );
        }
        const files: CommitFile[] = [{ path: rel(dashboardId), content: text }];
        const projectsText = textOf(shared.file);
        if (projectsText !== textOf(file)) files.push({ path: SHARED_PROJECTS_FILE, content: projectsText });
        const verb = !spec ? 'Delete' : c.baseHash === null ? 'Add' : 'Change';
        const message = `${verb} the ${c.title} dashboard`;
        let branch = c.branch;
        try {
          const reuse =
            branch && c.prNumber && c.state !== 'closed' && (await branchExists(root, branch))
              ? branch
              : null;
          if (reuse) await commitFilesOnBranch(root, { branch: reuse, message, files });
          else {
            // Fresh remote branches first, so a teammate's branch name isn't picked again.
            await remoteGit(['fetch', '--quiet', 'origin'], root, host).catch(() => '');
            branch = await freeBranch(root, dashboardId);
            await commitFilesToNewBranch(root, { base: `origin/${r.defaultBranch}`, branch, message, files });
          }
          await remoteGit(['push', '--quiet', 'origin', `${branch}:${branch}`], root, host);
        } catch (error) {
          const why =
            error instanceof StruktError ? error.message : gitProblem(error, host.displayName, slugOf(r));
          setChange(dashboardId, { state: 'failed', error: why, ...(branch ? { branch } : {}) });
          return viewOf(changeRow(dashboardId)!);
        }
        let pr = c.prNumber && c.prUrl && c.state !== 'closed' ? { number: c.prNumber, url: c.prUrl } : null;
        if (!pr) {
          if (!host.createDraftPr) {
            setChange(dashboardId, {
              state: 'failed',
              branch,
              error: `${host.displayName} can’t open PRs from Strukt. Open one for ${branch} yourself.`,
            });
            return viewOf(changeRow(dashboardId)!);
          }
          try {
            const made = await host.createDraftPr(repo, {
              head: branch!,
              base: r.defaultBranch,
              title: message,
              body: [
                `${message}, from Strukt's Home.`,
                '',
                `Review it, then merge it into ${r.defaultBranch}. Everyone who connected this repo gets it on their next fetch.`,
                '',
                "Fetched values, approvals and each person's range and filter stay on their Mac.",
              ].join('\n'),
            });
            pr = { number: made.number, url: made.url };
          } catch (error) {
            setChange(dashboardId, {
              state: 'failed',
              branch,
              error: `The branch is pushed, but ${host.displayName} didn’t open the PR: ${error instanceof Error ? error.message : String(error)}`,
            });
            return viewOf(changeRow(dashboardId)!);
          }
        }
        setChange(dashboardId, {
          state: 'in_review',
          branch,
          prNumber: pr.number,
          prUrl: pr.url,
          error: null,
        });
        deps.database.events.append({
          type: 'home_dashboards.shared',
          data: { dashboardId, branch, pr: pr.number },
        });
        return viewOf(changeRow(dashboardId)!);
      });
    },

    /**
     * A conflict or a closed PR, settled: `mine` keeps your change on top of the default branch
     * (its branch gets a merge of it, so the PR can merge cleanly), `main` drops your change.
     */
    resolve(input: z.input<typeof ResolveHomeChangeInput>): Promise<HomeChangeView | null> {
      const { dashboardId, keep } = ResolveHomeChangeInput.parse(input);
      return serial(async () => {
        const r = connectedRow();
        const root = folder();
        const c = changeRow(dashboardId);
        if (!c) return null;
        if (keep === 'main') {
          dropChange(dashboardId);
          deps.database.events.append({ type: 'home_dashboards.dropped', data: { dashboardId } });
          return null;
        }
        const main = mainText(dashboardId);
        const baseHash = main === null ? null : contentHash(main);
        // An open PR's branch takes the default branch in a merge that keeps your file.
        if (c.branch && c.prNumber && c.state !== 'closed' && (await branchExists(root, c.branch))) {
          const host = hostById(r.provider);
          const spec = specOfRow(c);
          const file = readProjects(root);
          const shared = spec ? toShared(spec, file) : { spec: null, file };
          const files: CommitFile[] = [
            { path: rel(dashboardId), content: shared.spec ? textOf(shared.spec) : null },
            { path: SHARED_PROJECTS_FILE, content: textOf(shared.file) },
          ];
          try {
            await commitFilesOnBranch(root, {
              branch: c.branch,
              message: `Keep this change to the ${c.title} dashboard over ${r.defaultBranch}`,
              files,
              merge: `origin/${r.defaultBranch}`,
            });
            await remoteGit(['push', '--quiet', 'origin', `${c.branch}:${c.branch}`], root, host);
          } catch (error) {
            setChange(dashboardId, {
              state: 'failed',
              error: gitProblem(error, host.displayName, slugOf(r)),
            });
            return viewOf(changeRow(dashboardId)!);
          }
          setChange(dashboardId, { baseHash, state: 'in_review', error: null });
        } else
          setChange(dashboardId, {
            baseHash,
            state: 'local',
            error: null,
            prNumber: null,
            prUrl: null,
            branch: null,
          });
        return viewOf(changeRow(dashboardId)!);
      });
    },
  };

  /** The first commit of an empty repo, with no parent. */
  async function commitTreeOnEmpty(root: string, files: CommitFile[]): Promise<string> {
    const env = { GIT_INDEX_FILE: path.join(root, '.git', 'strukt-first-index') };
    try {
      for (const f of files) {
        const sha = (
          await git(['hash-object', '-w', '--stdin'], { cwd: root, input: String(f.content) })
        ).trim();
        await git(['update-index', '--add', '--cacheinfo', `100644,${sha},${f.path}`], { cwd: root, env });
      }
      const tree = (await git(['write-tree'], { cwd: root, env })).trim();
      return (await git(['commit-tree', tree, '-m', 'Start the Home dashboards repo'], { cwd: root })).trim();
    } finally {
      rmSync(env.GIT_INDEX_FILE, { force: true });
    }
  }

  return service;
}
export type HomeDashboardsService = ReturnType<typeof createHomeDashboards>;
