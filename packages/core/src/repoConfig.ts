import { and, eq, repoConfigSeen, type Database } from '@strukt/db';
import {
  branchExists,
  changesOutside,
  commitFilesToNewBranch,
  commitPaths,
  currentBranch,
  fileAt,
  git,
  isAncestor,
  isValidBranchName,
  listWorktrees,
  pathStates,
  removeWorktree,
  resolveRef,
  trackedFiles,
} from '@strukt/git';
import {
  appKeyOf,
  contentHash,
  isPlainObject,
  ProjectMcpFile,
  projectFileOf,
  PROJECT_MCP_FILE,
  STRUKT_DIR,
  linkFree,
  SETTINGS_CATALOG,
  struktFileProblem,
  StruktError,
  struktFiles,
  type ProjectConfigRef,
  type StruktProblem,
} from '@strukt/shared';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ProjectsService } from './projects';
import { parseWorkflow } from './workflows/definition';

/**
 * Saved in the repo (D18.1, ADR 0015): what a repo's `.strukt/` holds, what changed on this Mac
 * (a diff per file), what a pull changed, and a confirmed commit of only those files, to a new
 * branch (opened as a space, so its draft PR goes through the usual Review and PR steps) or to
 * the main checkout when it is clean. Strukt never pushes here.
 */

const RelPath = z
  .string()
  .min(1)
  .max(300)
  .refine(
    (p) => !p.startsWith('/') && !p.split('/').some((s) => s === '..' || s === '' || s === '.'),
    'Give a path inside .strukt/.',
  );

export const RepoConfigInput = z.object({ projectId: z.string().min(1) }).strict();
export const RepoConfigDiffInput = z.object({ projectId: z.string().min(1), path: RelPath }).strict();
export const CommitRepoConfigInput = z
  .object({
    projectId: z.string().min(1),
    message: z.string().trim().min(1).max(500),
    /** `branch`: a new branch from the default branch. `main`: the clean main checkout's branch. */
    to: z.enum(['branch', 'main']).default('branch'),
    /** The new branch's name; a free `strukt/config` when left out. */
    branch: z.string().trim().min(1).max(200).optional(),
    /** Only these files (relative to `.strukt/`); every pending one when left out. */
    paths: z.array(RelPath).min(1).max(200).optional(),
    /** Open the new branch as a space, so its draft PR follows the usual steps. */
    openSpace: z.boolean().default(true),
    /** You saw the files and where they go, and said yes. */
    confirmed: z.literal(true),
  })
  .strict();

export const RepoConfigFileInput = RepoConfigDiffInput;

/** One part of what a file holds: a heading and its rows, in plain words. */
export interface RepoFilePart {
  title: string;
  rows: {
    name: string;
    detail: string;
    /** Names of secrets this row uses. Their values stay in each Mac's Keychain. */
    secrets?: string[];
  }[];
}

/** One `.strukt/` file to read: its text as on this Mac and what it holds. */
export interface RepoConfigFileView {
  path: string;
  /** Null when the file is gone on this Mac (deleted) or is an image. */
  text: string | null;
  /** Only the first part of a long file is in `text`. */
  truncated: boolean;
  /** `json`, `yaml`, `markdown`, `image` or `text`, for how the screen shows it. */
  format: 'json' | 'yaml' | 'markdown' | 'image' | 'text';
  /** What it holds, by kind: servers, dashboards, workflows, environments, settings. */
  parts: RepoFilePart[];
  /** Why the parts couldn't be read (broken JSON or YAML); the text still shows. */
  unreadable?: string;
  /** This project's own settings file (`project.json` or its `apps/<app>.json`). */
  own: boolean;
}

const MAX_FILE_TEXT = 200_000;

/** What a project file (`project.json`, `apps/<app>.json`) holds, as parts. */
function projectParts(value: Record<string, unknown>): RepoFilePart[] {
  const parts: RepoFilePart[] = [];
  const project = isPlainObject(value.project) ? value.project : {};
  if (typeof value.extends === 'string')
    parts.push({ title: 'Builds on', rows: [{ name: value.extends, detail: 'The whole repo’s settings' }] });
  const commands = isPlainObject(project.commands) ? project.commands : {};
  if (Object.keys(commands).length)
    parts.push({
      title: 'Commands',
      rows: Object.entries(commands).map(([name, cmd]) => ({ name, detail: String(cmd) })),
    });
  const envs = Array.isArray(project.environments) ? project.environments : [];
  if (envs.length)
    parts.push({
      title: 'Environments',
      rows: envs.filter(isPlainObject).map((e) => ({
        name: String(e.name ?? 'Unnamed'),
        detail: [
          typeof e.baseBranch === 'string' ? `From ${e.baseBranch}` : null,
          typeof e.url === 'string' ? e.url : null,
        ]
          .filter(Boolean)
          .join(', '),
      })),
    });
  const settings = isPlainObject(value.strukt) ? value.strukt : {};
  if (Object.keys(settings).length)
    parts.push({
      title: 'Settings',
      rows: Object.entries(settings).map(([key, v]) => ({
        name: SETTINGS_CATALOG.find((e) => e.key === key)?.label ?? key,
        detail: typeof v === 'string' ? v : JSON.stringify(v),
      })),
    });
  return parts;
}

/** What `mcp.json` holds: each server, how it runs or connects, and the secrets it names. */
function mcpParts(file: ProjectMcpFile): RepoFilePart[] {
  const servers = Object.entries(file.servers);
  const named = (rec: Record<string, unknown> | undefined) =>
    Object.entries(rec ?? {})
      .filter(([, v]) => typeof v !== 'string')
      .map(([k]) => k);
  const rows = (api: boolean) =>
    servers
      .filter(([, s]) => Boolean(s.api) === api)
      .map(([key, s]) => {
        const secrets = [
          ...named(s.env),
          ...named(s.headers),
          ...named(s.api?.headers),
          ...named(s.api?.query),
        ];
        const how = s.api
          ? `${s.api.method ?? 'GET'} ${s.api.url}`
          : s.command
            ? [s.command, ...(s.args ?? [])].join(' ')
            : `${s.url} (${s.transport ?? 'http'}${s.auth === 'oauth' ? ', browser sign-in' : ''})`;
        return {
          name: s.title ?? key,
          detail: s.projects?.length ? `${how}, only for ${s.projects.join(', ')}` : how,
          ...(secrets.length ? { secrets } : {}),
        };
      });
  const parts: RepoFilePart[] = [];
  const mcp = rows(false);
  const api = rows(true);
  if (mcp.length) parts.push({ title: 'MCP servers', rows: mcp });
  if (api.length) parts.push({ title: 'API sources', rows: api });
  return parts;
}

/** What a dashboard file holds: its title, its sources (server and tool) and its widgets. */
function dashboardParts(value: Record<string, unknown>): RepoFilePart[] {
  const sources = isPlainObject(value.sources) ? value.sources : {};
  const widgets = Array.isArray(value.widgets) ? value.widgets : [];
  const parts: RepoFilePart[] = [
    {
      title: 'Dashboard',
      rows: [
        {
          name: typeof value.title === 'string' ? value.title : 'Untitled',
          detail: `${widgets.length} widget${widgets.length === 1 ? '' : 's'}`,
        },
      ],
    },
  ];
  if (Object.keys(sources).length)
    parts.push({
      title: 'Calls',
      rows: Object.entries(sources)
        .filter(([, v]) => isPlainObject(v))
        .map(([id, v]) => {
          const src = v as Record<string, unknown>;
          return {
            name: id,
            detail: `${String(src.server)} › ${String(src.tool ?? src.resource ?? '')}`,
          };
        }),
    });
  return parts;
}

export type RepoFileState = 'in' | 'changed' | 'new' | 'deleted' | 'committed';

export interface RepoConfigFile {
  /** Relative to `.strukt/`. */
  path: string;
  /** In the repo as it is, changed or new on this Mac, deleted here, or committed on a branch. */
  state: RepoFileState;
  /** What it holds, in plain words. */
  what: string;
  /** A pull changed it since you last looked. */
  pulled: boolean;
  /** Why it can't be committed (not config, runtime data, a broken file). */
  problem?: string;
}

export interface RepoConfigStatus {
  projectId: string;
  /** The repo's main checkout. */
  root: string;
  repoName: string;
  /** The repo's folder is on this Mac. Without it, the project's settings stay in the database. */
  available: boolean;
  files: RepoConfigFile[];
  /** Files that would be committed. */
  pending: number;
  /** Files a pull changed since you last looked (`repoConfig.seen` clears it). */
  pulled: string[];
  problems: StruktProblem[];
  main: {
    /** The main checkout's branch, or null when detached. */
    branch: string | null;
    /** Nothing changed there outside `.strukt/`: committing there is possible. */
    clean: boolean;
    otherChanges: number;
  };
  branch: {
    /** A free name for the new branch. */
    suggested: string;
    /** From what the config commit would start. */
    base: string;
    /** The branch your pending files were last committed on, when one has them. */
    committedOn: string | null;
  };
  /** Kept on this Mac only: the secrets `mcp.json` names (their values are in the Keychain). */
  secrets: string[];
}

export interface RepoConfigCommit {
  sha: string;
  /** Where it went: the new branch, or the main checkout's branch. */
  branch: string;
  to: 'branch' | 'main';
  files: string[];
  /** The space the new branch opened in. */
  spaceId: string | null;
}

export interface RepoConfigDeps {
  database: Database;
  projects: ProjectsService;
  /** Opens a branch in a new space (`spaces.start` with `fromBranch`); left out in some tests. */
  openSpace?: (input: { projectId: string; branch: string; base: string; title: string }) => Promise<{
    id: string;
  }>;
  /** Whether a space in this repo already uses a branch name. */
  branchInUse?: (repoPath: string, branch: string) => boolean;
  /** The project has an open config space (ADR 0044). */
  hasConfigSpace?: (projectId: string) => boolean;
  /** Adds the pending `.strukt/` files to the config space, or starts it with them (ADR 0044). */
  addToConfigSpace?: (projectId: string) => Promise<{
    spaceId: string;
    branch: string;
    files: string[];
    started: boolean;
  }>;
}

export const OpenForCommitInput = z.object({ projectId: z.string().min(1) }).strict();

const CONFIG_BRANCH = 'strukt/config';

/** What a file in `.strukt/` holds, in plain words. */
function describe(root: string, rel: string): string {
  if (rel === '.gitignore') return 'Generated. Keeps local/ out of git.';
  if (rel === 'project.json') return 'Settings for everyone who opens the repo';
  if (rel === PROJECT_MCP_FILE) return 'MCP server definitions, secret names only';
  if (rel.startsWith('rules')) return 'Project rules for agents';
  const app = rel.match(/^apps\/([^/]+)\.json$/);
  if (app) return `${app[1]}: its own settings, on top of project.json`;
  const text = (() => {
    try {
      if (!linkFree(root, path.join(root, STRUKT_DIR, rel))) return '';
      return readFileSync(path.join(root, STRUKT_DIR, rel), 'utf8');
    } catch {
      return '';
    }
  })();
  if (/workflows\/[^/]+\.ya?ml$/.test(rel)) {
    const name = text
      .match(/^name:\s*(.+)$/m)?.[1]
      ?.trim()
      .replace(/^['"]|['"]$/g, '');
    return name ? `Workflow: ${name}` : 'A workflow';
  }
  if (rel.startsWith('dashboards/')) {
    try {
      const v: unknown = JSON.parse(text);
      if (isPlainObject(v) && typeof v.title === 'string') return `Dashboard: ${v.title}`;
    } catch {
      // shown without its title
    }
    return 'A dashboard';
  }
  return 'Not project config';
}

/** Unified diff lines for the screen: `@` hunk heads, `+`, `-` and ` ` context. */
export interface DiffLine {
  kind: '+' | '-' | ' ' | '@';
  text: string;
}

const MAX_DIFF_LINES = 2000;

function parseDiff(out: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let inHunk = false;
  for (const line of out.split('\n')) {
    if (line.startsWith('@@')) {
      inHunk = true;
      lines.push({ kind: '@', text: line });
    } else if (inHunk && /^[ +-]/.test(line))
      lines.push({ kind: line[0] as DiffLine['kind'], text: line.slice(1) });
    if (lines.length >= MAX_DIFF_LINES) break;
  }
  return lines;
}

const asLines = (text: string, kind: '+' | '-'): DiffLine[] =>
  text
    .replace(/\n$/, '')
    .split('\n')
    .slice(0, MAX_DIFF_LINES)
    .map((t) => ({ kind, text: t }));

/** A cached status is read again after this long even when nothing it reads seems to change. */
export const STATUS_CACHE_MAX_AGE_MS = 5 * 60_000;

/** Size and change time of a path, or nothing when it isn't there. */
function stamp(file: string): string {
  try {
    const st = statSync(file);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return '-';
  }
}

/** Every file under `dir` with its stamp, a few levels deep. */
function stampTree(dir: string, depth = 0, out: string[] = []): string[] {
  if (depth > 6) return out;
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return out;
  }
  for (const name of names) {
    const full = path.join(dir, name);
    out.push(`${full}=${stamp(full)}`);
    try {
      if (statSync(full).isDirectory()) stampTree(full, depth + 1, out);
    } catch {
      // Gone since it was listed.
    }
  }
  return out;
}

/** The repo's git folders: its own (a worktree's lives elsewhere) and the shared one. */
function gitDirsOf(root: string): string[] {
  const dotGit = path.join(root, '.git');
  let dir = dotGit;
  try {
    if (statSync(dotGit).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'));
      if (m) dir = path.resolve(root, m[1]!.trim());
    }
  } catch {
    return [];
  }
  const dirs = [dir];
  try {
    dirs.push(path.resolve(dir, readFileSync(path.join(dir, 'commondir'), 'utf8').trim()));
  } catch {
    // Not a worktree.
  }
  return dirs;
}

/**
 * Git is in the middle of changing the checkout: a checkout, pull, merge, rebase, cherry-pick or
 * revert holds the index lock or has left its state behind. Files can be missing only for now.
 */
export function repoBusy(root: string): boolean {
  const marks = [
    'index.lock',
    'MERGE_HEAD',
    'rebase-merge',
    'rebase-apply',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
  ];
  return gitDirsOf(root).some((dir) => marks.some((m) => existsSync(path.join(dir, m))));
}

/**
 * What a status reads, without running git: the `.strukt/` files, the index, HEAD, packed refs
 * and the config branches. Equal fingerprints give the same `.strukt/` states.
 */
export function statusFingerprint(root: string): string {
  const parts = stampTree(path.join(root, STRUKT_DIR));
  for (const dir of gitDirsOf(root)) {
    for (const f of ['HEAD', 'index', 'packed-refs']) parts.push(`${f}=${stamp(path.join(dir, f))}`);
    try {
      parts.push(`HEAD:${readFileSync(path.join(dir, 'HEAD'), 'utf8').trim()}`);
    } catch {
      // A worktree's HEAD is in its own folder only.
    }
    parts.push(...stampTree(path.join(dir, 'refs', 'heads')));
  }
  return contentHash(parts.join('\n'));
}

export function createRepoConfig(deps: RepoConfigDeps) {
  const { db } = deps.database;
  /** Cached statuses for the project's page, by project (see `cachedStatus`). */
  const statusCache = new Map<
    string,
    { key: string; at: number; value: Promise<RepoConfigStatus>; refreshing: boolean }
  >();
  /** Bumped when what was seen changes, so a cached status never shows an old "pulled". */
  let seenVersion = 0;

  const refOf = (projectId: string): ProjectConfigRef & { name: string; defaultBranch: string } => {
    const p = deps.projects.summary(projectId);
    return {
      root: p.repoPath,
      appPath: p.appPath,
      name: path.basename(p.repoPath),
      defaultBranch: p.defaultBranch,
    };
  };
  const rel = (p: string) => `${STRUKT_DIR}/${p}`;
  const readHere = (root: string, p: string): string | null => {
    try {
      if (!linkFree(root, path.join(root, STRUKT_DIR, p))) return null;
      return readFileSync(path.join(root, STRUKT_DIR, p), 'utf8');
    } catch {
      return null;
    }
  };

  const seenOf = (root: string) =>
    new Map(
      db
        .select()
        .from(repoConfigSeen)
        .where(eq(repoConfigSeen.root, root))
        .all()
        .map((r) => [r.path, r.hash]),
    );
  const remember = (root: string, entries: { path: string; hash: string | null }[]) => {
    seenVersion++;
    deps.database.transaction(() => {
      for (const e of entries) {
        db.delete(repoConfigSeen)
          .where(and(eq(repoConfigSeen.root, root), eq(repoConfigSeen.path, e.path)))
          .run();
        if (e.hash) db.insert(repoConfigSeen).values({ root, path: e.path, hash: e.hash }).run();
      }
    });
  };

  /**
   * Clears config branches nothing needs any more, so they don't pile up: a `strukt/config*`
   * branch no live space uses and whose commits are all in the default branch (merged, or never
   * committed to). Its worktree goes too when it has no changes; one with changes is kept, and
   * so is its branch. Returns the branches removed.
   */
  async function pruneConfigBranches(
    projectId: string,
    root: string,
    defaultBranch: string,
  ): Promise<string[]> {
    const base = await baseOf(root, defaultBranch);
    const out = await git(['for-each-ref', '--format=%(refname:short)', `refs/heads/${CONFIG_BRANCH}*`], {
      cwd: root,
    }).catch(() => '');
    const branches = out.split('\n').filter((b) => b === CONFIG_BRANCH || b.startsWith(`${CONFIG_BRANCH}-`));
    if (!branches.length) return [];
    const trees = await listWorktrees(root).catch(() => []);
    const removed: string[] = [];
    for (const branch of branches) {
      if (deps.branchInUse?.(root, branch)) continue;
      if (!(await isAncestor(root, branch, base).catch(() => false))) continue;
      const tree = trees.find((t) => t.branch === branch);
      if (tree && !tree.prunable) {
        const dirty = await git(['status', '--porcelain'], { cwd: tree.path }).catch(() => 'unknown');
        if (dirty.trim()) continue;
        if (
          !(await removeWorktree(root, tree.path).then(
            () => true,
            () => false,
          ))
        )
          continue;
      }
      if (tree?.prunable) await git(['worktree', 'prune'], { cwd: root }).catch(() => '');
      const deleted = await git(['branch', '-d', '--', branch], { cwd: root }).then(
        () => true,
        () => false,
      );
      if (deleted) removed.push(branch);
    }
    if (removed.length)
      deps.database.events.append({
        type: 'repo_config.pruned',
        subjectType: 'project',
        subjectId: projectId,
        data: { branches: removed },
      });
    return removed;
  }

  /** A free branch name: `strukt/config`, then `strukt/config-2`, … */
  async function freeBranch(root: string): Promise<string> {
    // A space may still hold a name whose git branch is gone (a setup that failed).
    const taken = async (name: string) =>
      (deps.branchInUse?.(root, name) ?? false) || branchExists(root, name);
    if (!(await taken(CONFIG_BRANCH))) return CONFIG_BRANCH;
    for (let i = 2; i < 100; i++) if (!(await taken(`${CONFIG_BRANCH}-${i}`))) return `${CONFIG_BRANCH}-${i}`;
    throw new StruktError('CONFLICT', 'Too many strukt/config branches. Give the branch a name.');
  }

  /** The base for a new config branch: the local default branch, else its remote one. */
  async function baseOf(root: string, defaultBranch: string): Promise<string> {
    if (await resolveRef(root, `refs/heads/${defaultBranch}`)) return defaultBranch;
    if (await resolveRef(root, `refs/remotes/origin/${defaultBranch}`)) return `origin/${defaultBranch}`;
    return 'HEAD';
  }

  /** The most recent `strukt/config*` branch whose files equal the pending ones here. */
  async function committedOn(root: string, pending: RepoConfigFile[]): Promise<string | null> {
    if (!pending.length) return null;
    const out = await git(
      ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', `refs/heads/${CONFIG_BRANCH}*`],
      { cwd: root },
    ).catch(() => '');
    for (const branch of out.split('\n').filter(Boolean).slice(0, 5)) {
      let all = true;
      for (const f of pending) {
        const there = await fileAt(root, branch, rel(f.path));
        if ((there ?? null) !== readHere(root, f.path)) {
          all = false;
          break;
        }
      }
      if (all) return branch;
    }
    return null;
  }

  async function status(input: z.input<typeof RepoConfigInput>): Promise<RepoConfigStatus> {
    const { projectId } = RepoConfigInput.parse(input);
    const ref = refOf(projectId);
    const empty: RepoConfigStatus = {
      projectId,
      root: ref.root,
      repoName: ref.name,
      available: false,
      files: [],
      pending: 0,
      pulled: [],
      problems: [],
      main: { branch: null, clean: false, otherChanges: 0 },
      branch: { suggested: CONFIG_BRANCH, base: ref.defaultBranch, committedOn: null },
      secrets: [],
    };
    if (!existsSync(ref.root)) return empty;
    const prefix = `${STRUKT_DIR}/`;
    const tracked = (await trackedFiles(ref.root, STRUKT_DIR).catch(() => [] as string[]))
      .filter((f) => f.startsWith(prefix))
      .map((f) => f.slice(prefix.length));
    const states = new Map(
      (await pathStates(ref.root, STRUKT_DIR).catch(() => []))
        .filter((s) => s.path.startsWith(prefix))
        .map((s) => [s.path.slice(prefix.length), s.state]),
    );
    const names = [...new Set([...tracked, ...struktFiles(ref.root), ...states.keys()])]
      .filter((n) => !n.startsWith('local/'))
      .sort();
    const seen = seenOf(ref.root);
    const firstLook = seen.size === 0;
    const files: RepoConfigFile[] = names.map((name) => {
      const state: RepoFileState = states.get(name) ?? 'in';
      const text = readHere(ref.root, name);
      const problem = text === null ? null : struktFileProblem(name, text);
      const pulled = state === 'in' && !firstLook && text !== null && seen.get(name) !== contentHash(text);
      return {
        path: name,
        state,
        what: describe(ref.root, name),
        pulled,
        ...(problem ? { problem: problem.reason } : {}),
      };
    });
    if (firstLook)
      remember(
        ref.root,
        files
          .filter((f) => f.state === 'in')
          .map((f) => ({ path: f.path, hash: contentHash(readHere(ref.root, f.path) ?? '') })),
      );
    const pendingFiles = files.filter((f) => f.state !== 'in' && !f.problem);
    const onBranch = await committedOn(ref.root, pendingFiles);
    if (onBranch) for (const f of pendingFiles) f.state = 'committed';
    const others = await changesOutside(ref.root, STRUKT_DIR).catch(() => ['?']);
    const mcp = (() => {
      const text = readHere(ref.root, PROJECT_MCP_FILE);
      if (!text) return null;
      try {
        const parsed = ProjectMcpFile.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    })();
    const secrets = Object.values(mcp?.servers ?? {}).flatMap((s) => [
      ...Object.entries(s.env ?? {})
        .filter(([, v]) => typeof v !== 'string')
        .map(([k]) => k),
      ...Object.entries(s.headers ?? {})
        .filter(([, v]) => typeof v !== 'string')
        .map(([k]) => k),
    ]);
    return {
      ...empty,
      available: true,
      files,
      pending: onBranch ? 0 : pendingFiles.length,
      pulled: files.filter((f) => f.pulled).map((f) => f.path),
      problems: files.filter((f) => f.problem).map((f) => ({ path: f.path, reason: f.problem! })),
      main: {
        branch: await currentBranch(ref.root),
        clean: others.length === 0,
        otherChanges: others.length,
      },
      branch: {
        suggested: await freeBranch(ref.root),
        base: await baseOf(ref.root, ref.defaultBranch),
        committedOn: onBranch,
      },
      secrets: [...new Set(secrets)].sort(),
    };
  }

  /**
   * The status as a project's page polls it (F-005): a full status runs a dozen git commands, so
   * it is kept until a `.strukt/` file, the index, HEAD or a branch changes (checked with file
   * times, no git). Past `STATUS_CACHE_MAX_AGE_MS` the kept one answers while a fresh one runs.
   */
  async function cachedStatus(
    input: z.input<typeof RepoConfigInput>,
    at = Date.now(),
  ): Promise<RepoConfigStatus> {
    const { projectId } = RepoConfigInput.parse(input);
    const root = refOf(projectId).root;
    const keyNow = () => `${seenVersion}|${statusFingerprint(root)}`;
    const key = keyNow();
    const hit = statusCache.get(projectId);
    if (hit && hit.key === key) {
      if (at - hit.at >= STATUS_CACHE_MAX_AGE_MS && !hit.refreshing) {
        hit.refreshing = true;
        const next = status({ projectId });
        void next.then(
          () => {
            if (statusCache.get(projectId) === hit)
              statusCache.set(projectId, { key: keyNow(), at: Date.now(), value: next, refreshing: false });
          },
          () => (hit.refreshing = false),
        );
      }
      return hit.value;
    }
    const value = status({ projectId });
    const entry = { key, at, value, refreshing: false };
    statusCache.set(projectId, entry);
    // git refreshes its index as it reads, and a first look notes what is there: the key is
    // taken again once the status is done. A failed read isn't kept.
    value.then(
      () => (entry.key = keyNow()),
      () => {
        if (statusCache.get(projectId) === entry) statusCache.delete(projectId);
      },
    );
    return value;
  }

  return {
    /** Where a project's own file is in `.strukt/` (`project.json` or `apps/<app>.json`). */
    fileOf(projectId: string): string {
      return projectFileOf(refOf(projectId));
    },
    /** The app's name in `.strukt/apps/`, null for the whole repo. */
    appOf(projectId: string): string | null {
      return appKeyOf(refOf(projectId).appPath);
    },

    status,
    cachedStatus,

    /** One file's changes on this Mac, against the repo's HEAD. */
    async diff(input: z.input<typeof RepoConfigDiffInput>): Promise<{ path: string; lines: DiffLine[] }> {
      const { projectId, path: p } = RepoConfigDiffInput.parse(input);
      const ref = refOf(projectId);
      if (!existsSync(ref.root)) throw new StruktError('NOT_FOUND', `${ref.name} isn't on this Mac.`);
      const here = readHere(ref.root, p);
      const head = await fileAt(ref.root, 'HEAD', rel(p));
      if (head === null) return { path: p, lines: here === null ? [] : asLines(here, '+') };
      if (here === null) return { path: p, lines: asLines(head, '-') };
      const out = await git(['diff', '--no-color', '--no-ext-diff', 'HEAD', '--', rel(p)], { cwd: ref.root });
      return { path: p, lines: parseDiff(out) };
    },

    /**
     * One file to read, as it is on this Mac: its text and what it holds (servers, dashboard
     * calls, workflow phases, environments, settings). Secrets are only ever named in these
     * files; their values stay in the Keychain and never show here.
     */
    async file(input: z.input<typeof RepoConfigFileInput>): Promise<RepoConfigFileView> {
      const { projectId, path: p } = RepoConfigFileInput.parse(input);
      const ref = refOf(projectId);
      if (!existsSync(ref.root)) throw new StruktError('NOT_FOUND', `${ref.name} isn't on this Mac.`);
      if (p.startsWith('local/'))
        throw new StruktError('INVALID_INPUT', 'Files in .strukt/local/ stay out of Saved in the repo.');
      const format: RepoConfigFileView['format'] = /\.json$/.test(p)
        ? 'json'
        : /\.ya?ml$/.test(p)
          ? 'yaml'
          : /\.md$/.test(p)
            ? 'markdown'
            : /^icons\//.test(p)
              ? 'image'
              : 'text';
      const here = format === 'image' ? null : readHere(ref.root, p);
      // Deleted on this Mac: show it as the repo has it.
      const text = here ?? (format === 'image' ? null : await fileAt(ref.root, 'HEAD', rel(p)));
      const view: RepoConfigFileView = {
        path: p,
        text: text === null ? null : text.slice(0, MAX_FILE_TEXT),
        truncated: (text?.length ?? 0) > MAX_FILE_TEXT,
        format,
        parts: [],
        own: p === projectFileOf(ref),
      };
      if (text === null) return view;
      try {
        if (p === PROJECT_MCP_FILE) {
          const parsed = ProjectMcpFile.safeParse(JSON.parse(text));
          if (parsed.success) view.parts = mcpParts(parsed.data);
          else view.unreadable = parsed.error.issues[0]?.message ?? 'Not a valid mcp.json.';
        } else if (p.startsWith('dashboards/')) {
          const value: unknown = JSON.parse(text);
          if (isPlainObject(value)) view.parts = dashboardParts(value);
        } else if (/(^|\/)workflows\/[^/]+\.ya?ml$/.test(p)) {
          const wf = parseWorkflow(text, path.basename(p).replace(/\.ya?ml$/, ''));
          view.parts = [
            {
              title: 'Workflow',
              rows: [{ name: wf.name, detail: wf.description || 'No description' }],
            },
            ...(wf.phases.length
              ? [
                  {
                    title: 'Phases',
                    rows: wf.phases.map((ph) => ({
                      name: ph.name,
                      detail: ph.requirements.length
                        ? `Waits for ${ph.requirements.join(', ')}`
                        : 'No requirements',
                    })),
                  },
                ]
              : []),
          ];
        } else if (p === 'project.json' || /^apps\/[^/]+\.json$/.test(p)) {
          const value: unknown = JSON.parse(text);
          if (isPlainObject(value)) view.parts = projectParts(value);
        }
      } catch (e) {
        view.unreadable = e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e);
      }
      return view;
    },

    /** You looked at what a pull changed: those files no longer show as pulled. */
    seen(input: z.input<typeof RepoConfigInput>): { seen: number } {
      const { projectId } = RepoConfigInput.parse(input);
      const ref = refOf(projectId);
      const names = struktFiles(ref.root).filter((n) => !n.startsWith('local/'));
      const known = [...seenOf(ref.root).keys()];
      remember(ref.root, [
        ...names.map((n) => ({ path: n, hash: contentHash(readHere(ref.root, n) ?? '') })),
        ...known.filter((k) => !names.includes(k)).map((k) => ({ path: k, hash: null })),
      ]);
      return { seen: names.length };
    },

    /**
     * Commits only `.strukt/` config files, after you confirmed them and where they go. Files
     * that aren't config (or hold runtime data) are refused; `local/` never goes.
     */
    /**
     * Puts the project's pending `.strukt/` files in its config space (ADR 0044), uncommitted, so
     * you review and commit them there: added to the open one, or a config space started with them.
     */
    async openForCommit(
      input: z.input<typeof OpenForCommitInput>,
    ): Promise<{ spaceId: string; branch: string; files: string[] }> {
      const { projectId } = OpenForCommitInput.parse(input);
      const ref = refOf(projectId);
      if (!existsSync(ref.root)) throw new StruktError('NOT_FOUND', `${ref.name} isn't on this Mac.`);
      if (!deps.addToConfigSpace) throw new StruktError('UNAVAILABLE', 'Spaces start in the engine.');
      // Config branches nothing needs any more go first, so a new one starts on strukt/config.
      if (!deps.hasConfigSpace?.(projectId))
        await pruneConfigBranches(projectId, ref.root, ref.defaultBranch);
      const added = await deps.addToConfigSpace(projectId);
      deps.database.events.append({
        type: 'repo_config.opened_for_commit',
        subjectType: 'project',
        subjectId: projectId,
        data: { branch: added.branch, files: added.files, spaceId: added.spaceId, reused: !added.started },
      });
      return { spaceId: added.spaceId, branch: added.branch, files: added.files };
    },

    async commit(input: z.input<typeof CommitRepoConfigInput>): Promise<RepoConfigCommit> {
      const data = CommitRepoConfigInput.parse(input);
      const ref = refOf(data.projectId);
      const now = await status({ projectId: data.projectId });
      if (!now.available) throw new StruktError('NOT_FOUND', `${ref.name} isn't on this Mac.`);
      const pending = now.files.filter((f) => f.state !== 'in');
      const wanted = data.paths ?? pending.filter((f) => !f.problem).map((f) => f.path);
      if (!wanted.length) throw new StruktError('CONFLICT', 'Nothing in .strukt/ to commit.');
      for (const p of wanted) {
        const f = now.files.find((x) => x.path === p);
        if (!f || f.state === 'in')
          throw new StruktError('INVALID_INPUT', `.strukt/${p} has no changes to commit.`);
        if (f.problem)
          throw new StruktError('INVALID_INPUT', `.strukt/${p} can't be committed: ${f.problem}`);
      }
      let result: RepoConfigCommit;
      if (data.to === 'main') {
        if (!now.main.branch)
          throw new StruktError('CONFLICT', 'The main checkout is not on a branch. Commit to a new branch.');
        if (!now.main.clean)
          throw new StruktError(
            'CONFLICT',
            `The main checkout has ${now.main.otherChanges} other change${now.main.otherChanges === 1 ? '' : 's'}. Commit to a new branch instead.`,
          );
        const sha = await commitPaths(ref.root, wanted.map(rel), data.message);
        result = { sha, branch: now.main.branch, to: 'main', files: wanted, spaceId: null };
        remember(
          ref.root,
          wanted.map((p) => {
            const text = readHere(ref.root, p);
            return { path: p, hash: text === null ? null : contentHash(text) };
          }),
        );
      } else {
        if (!data.branch) await pruneConfigBranches(data.projectId, ref.root, ref.defaultBranch);
        const branch = data.branch ?? (await freeBranch(ref.root));
        if (!(await isValidBranchName(ref.root, branch)))
          throw new StruktError('INVALID_INPUT', `${branch} is not a valid branch name.`);
        if (await branchExists(ref.root, branch))
          throw new StruktError('CONFLICT', `A branch called ${branch} already exists. Pick another name.`);
        const sha = await commitFilesToNewBranch(ref.root, {
          base: now.branch.base,
          branch,
          message: data.message,
          files: wanted.map((p) => ({ path: rel(p), content: readHere(ref.root, p) })),
        });
        let spaceId: string | null = null;
        if (data.openSpace && deps.openSpace)
          spaceId = (
            await deps.openSpace({
              projectId: data.projectId,
              branch,
              base: now.branch.base.replace(/^origin\//, ''),
              title: 'Project config',
            })
          ).id;
        result = { sha, branch, to: 'branch', files: wanted, spaceId };
      }
      deps.database.events.append({
        type: 'repo_config.committed',
        subjectType: 'project',
        subjectId: data.projectId,
        data: { sha: result.sha, branch: result.branch, to: result.to, files: result.files },
      });
      return result;
    },
  };
}
export type RepoConfigService = ReturnType<typeof createRepoConfig>;
