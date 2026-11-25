import type { Database, Space, SpaceKind } from '@strukt/db';
import { fileAt, git } from '@strukt/git';
import { contentHash, linkFree, STRUKT_DIR, StruktError, struktFiles } from '@strukt/shared';
import { existsSync, mkdirSync, readFileSync, rmSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ProjectsService } from './projects';
import type { RepoConfigService, RepoConfigStatus } from './repoConfig';

/**
 * The config space (ADR 0044): one open space per repo, of the internal kind `config`, where its
 * `.strukt/` changes collect before they are committed and shipped as a PR, like any space. Strukt
 * keeps writing config in the main checkout, where it takes effect on this Mac. "Add to the config
 * space" copies those changes in, and "Start a config space" starts one with them. While it is
 * open, its `.strukt/` is watched: a change made there (by hand, by its agent) is mirrored to the
 * main checkout when that file has no other change there, so the screens that read it show it.
 */

const RelPath = z
  .string()
  .min(1)
  .max(300)
  .refine(
    (p) =>
      !p.startsWith('/') &&
      !p.startsWith('local/') &&
      !p.split('/').some((s) => s === '..' || s === '' || s === '.'),
    'Give a path inside .strukt/.',
  );

export const ConfigSpaceInput = z.object({ projectId: z.string().min(1) }).strict();
export const AddToConfigSpaceInput = z
  .object({
    projectId: z.string().min(1),
    /** Only these files (relative to `.strukt/`); every change not in the config space yet when left out. */
    paths: z.array(RelPath).min(1).max(200).optional(),
    /** You saw the files and where they go, and said yes. */
    confirmed: z.literal(true),
  })
  .strict();
export const UseAsConfigSpaceInput = z
  .object({ projectId: z.string().min(1), spaceId: z.string().min(1), confirmed: z.literal(true) })
  .strict();

/** A file waiting in the config space: not committed yet, or committed on its branch. */
export interface ConfigSpaceFile {
  /** Relative to `.strukt/`. */
  path: string;
  state: 'uncommitted' | 'committed';
}

/** An open space that could be the config space: its changes are only in `.strukt/`. */
export interface ConfigSpaceCandidate {
  id: string;
  title: string;
  branch: string;
  files: string[];
}

export interface ConfigSpaceStatus {
  projectId: string;
  /** The repo's folder is on this Mac. */
  available: boolean;
  space: {
    id: string;
    title: string;
    branch: string;
    status: string;
    /** Its folder exists: changes can be added. */
    ready: boolean;
    pr: { url: string | null; key: string | null } | null;
  } | null;
  /** What waits in the config space, against its base. */
  waiting: ConfigSpaceFile[];
  /** Changes in the main checkout the config space doesn't have yet. */
  toAdd: string[];
  /** Changed in the config space and differently in the main checkout: not mirrored. */
  conflicts: string[];
  /** Open spaces with only `.strukt/` changes, offered when there is no config space. */
  candidates: ConfigSpaceCandidate[];
}

export interface ConfigSpaceAdded {
  spaceId: string;
  title: string;
  branch: string;
  /** True when this started the config space. */
  started: boolean;
  files: string[];
}

export interface ConfigSpaceChange {
  projectId: string;
  spaceId: string;
  /** Files that changed in the config space, relative to `.strukt/`. */
  paths: string[];
  /** Copied to the main checkout. */
  mirrored: string[];
  /** Changed in both places: left as they are. */
  conflicts: string[];
}

export interface ConfigSpacesDeps {
  projects: ProjectsService;
  repoConfig: Pick<RepoConfigService, 'status' | 'cachedStatus'>;
  spaces: {
    list(input: { includeArchived?: boolean }): Space[];
    get(id: string): Space;
    setKind(id: string, kind: SpaceKind): Space;
  };
  events: Database['events'];
  /** Starts a blank space on a new branch (or an existing one) with files copied or written in, uncommitted. */
  startSpace?: (input: {
    projectId: string;
    title: string;
    branch?: string;
    fromBranch?: string;
    brief: string;
    copy?: string[];
    write?: { path: string; content: string }[];
  }) => Promise<{ id: string; title: string; branch: string }>;
  /** Whether a space of this repo uses the branch. */
  branchInUse?: (repoPath: string, branch: string) => boolean;
  /** A dashboard's own change waits in this space (ADR 0032): its file stays out of the main checkout. */
  heldForDashboard?: (spaceId: string, rel: string) => boolean;
}

const CLOSED = new Set(['archived', 'done', 'merged']);
const CONFIG_BRANCH = 'strukt/config';
const isConfigBranch = (b: string) => b === CONFIG_BRANCH || /^strukt\/config-\d+$/.test(b);
const rel = (p: string) => `${STRUKT_DIR}/${p}`;
export const CONFIG_SPACE_TITLE = 'Project config';

/** The brief a config space starts with. */
export function configSpaceBrief(repoName: string): string {
  return [
    `# Project config for ${repoName}`,
    '',
    'Strukt collects the changes to this repo’s .strukt/ folder here: settings, MCP servers, API sources, dashboards and workflows. Strukt adds them when you choose Add to the config space.',
    '',
    'Review the files, commit them, then open a draft PR like any space. Edits you make to .strukt/ here show in Strukt on this Mac.',
    '',
  ].join('\n');
}

/** One `.strukt/` file's bytes (icons are images, not text), or null. */
function readIn(root: string, p: string): Buffer | null {
  const full = path.join(root, STRUKT_DIR, p);
  try {
    if (!linkFree(root, full)) return null;
    return readFileSync(full);
  } catch {
    return null;
  }
}

/** Whether two reads hold the same bytes (both missing counts as the same). */
const same = (a: Buffer | null, b: Buffer | null) => (a === null || b === null ? a === b : a.equals(b));

/** Writes (or deletes, for null) one `.strukt/` file, never through a link. */
function writeIn(root: string, p: string, text: Buffer | null): boolean {
  const full = path.join(root, STRUKT_DIR, p);
  if (!linkFree(root, full)) return false;
  if (text === null) rmSync(full, { force: true });
  else {
    mkdirSync(path.dirname(full), { recursive: true });
    if (!linkFree(root, full)) return false;
    writeFileSync(full, text);
  }
  return true;
}

/** `.strukt/` files in a folder, by content hash. */
function snapshot(root: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of struktFiles(root)) {
    const text = readIn(root, f);
    if (text !== null) out.set(f, contentHash(text));
  }
  return out;
}

export function createConfigSpaces(deps: ConfigSpacesDeps) {
  const rootOf = (projectId: string) => deps.projects.summary(projectId).repoPath;
  /** Last seen `.strukt/` of each config space, by space id. */
  const seen = new Map<string, Map<string, string>>();
  /** What was last mirrored between a config space and the main checkout: `${spaceId}:${path}` → hash. */
  const synced = new Map<string, string | null>();
  const conflicts = new Map<string, Set<string>>();
  const watchers = new Map<string, { watcher: FSWatcher; timer: NodeJS.Timeout | null }>();
  let listener: ((change: ConfigSpaceChange) => void) | null = null;

  const sameRepo = (space: Space, root: string) => {
    try {
      return rootOf(space.projectId) === root;
    } catch {
      return false;
    }
  };
  const ready = (space: Space) => Boolean(space.worktreePath && existsSync(space.worktreePath));

  /** The repo's open config space. Strukt's own `strukt/config` spaces from before are recognized. */
  function find(projectId: string): Space | null {
    const root = rootOf(projectId);
    const open = deps.spaces.list({}).filter((s) => !CLOSED.has(s.status) && sameRepo(s, root));
    const tagged = open.find((s) => s.kind === 'config');
    if (tagged) return tagged;
    // A space Strukt opened to commit the config before there were config spaces (ADR 0015).
    const older = open.find((s) => isConfigBranch(s.branch));
    if (!older) return null;
    const space = deps.spaces.setKind(older.id, 'config');
    deps.events.append({
      type: 'config_space.recognized',
      subjectType: 'space',
      subjectId: space.id,
      data: { projectId, branch: space.branch, how: 'branch' },
    });
    return space;
  }

  /** Files that differ in a space from its base: committed on its branch, or not committed yet. */
  async function changedIn(space: Space): Promise<ConfigSpaceFile[]> {
    const tree = space.worktreePath!;
    const out = new Map<string, ConfigSpaceFile['state']>();
    const prefix = `${STRUKT_DIR}/`;
    for (const base of [space.base, `origin/${space.base.replace(/^origin\//, '')}`]) {
      const names = await git(['diff', '--name-only', '--no-renames', `${base}...HEAD`, '--'], {
        cwd: tree,
      }).catch(() => null);
      if (names === null) continue;
      for (const n of names.split('\n').filter(Boolean)) out.set(n, 'committed');
      break;
    }
    const status = await git(['status', '--porcelain', '--untracked-files=all', '--no-renames'], {
      cwd: tree,
    }).catch(() => '');
    for (const line of status.split('\n').filter(Boolean)) {
      const name = line.slice(3).replace(/^"|"$/g, '');
      out.set(name, 'uncommitted');
    }
    return [...out]
      .map(([name, state]) => ({ name, state }))
      .filter(({ name }) => !name.startsWith(`${prefix}local/`))
      .map(({ name, state }) => ({ path: name, state }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  /** The repo's pending `.strukt/` files in the main checkout (changed, new or deleted, not broken). */
  const pendingOf = (st: RepoConfigStatus) => st.files.filter((f) => f.state !== 'in' && !f.problem);

  async function status(input: z.input<typeof ConfigSpaceInput>): Promise<ConfigSpaceStatus> {
    const { projectId } = ConfigSpaceInput.parse(input);
    const root = rootOf(projectId);
    const empty: ConfigSpaceStatus = {
      projectId,
      available: false,
      space: null,
      waiting: [],
      toAdd: [],
      conflicts: [],
      candidates: [],
    };
    if (!existsSync(root)) return empty;
    const repo = await deps.repoConfig.cachedStatus({ projectId });
    const space = find(projectId);
    const pending = pendingOf(repo).map((f) => f.path);
    if (!space) {
      const candidates: ConfigSpaceCandidate[] = [];
      for (const s of deps.spaces.list({})) {
        if (CLOSED.has(s.status) || s.kind === 'config' || !ready(s) || !sameRepo(s, root)) continue;
        const files = await changedIn(s);
        if (files.length && files.every((f) => f.path.startsWith(`${STRUKT_DIR}/`)))
          candidates.push({
            id: s.id,
            title: s.title,
            branch: s.branch,
            files: files.map((f) => f.path.slice(STRUKT_DIR.length + 1)),
          });
      }
      return { ...empty, available: true, toAdd: pending, candidates };
    }
    const tree = ready(space) ? space.worktreePath! : null;
    const waiting = tree
      ? (await changedIn(space))
          .filter((f) => f.path.startsWith(`${STRUKT_DIR}/`))
          .map((f) => ({ ...f, path: f.path.slice(STRUKT_DIR.length + 1) }))
      : [];
    return {
      ...empty,
      available: true,
      space: {
        id: space.id,
        title: space.title,
        branch: space.branch,
        status: space.status,
        ready: Boolean(tree),
        pr: space.pr ? { url: space.pr.url ?? null, key: space.pr.key ?? null } : null,
      },
      waiting,
      toAdd: tree ? pending.filter((p) => !same(readIn(root, p), readIn(tree, p))) : pending,
      conflicts: [...(conflicts.get(space.id) ?? [])].sort(),
    };
  }

  /** Remembers a config space's `.strukt/` as it is now, so Strukt's own writes aren't mirrored back. */
  function resnap(space: Space): void {
    if (ready(space)) seen.set(space.id, snapshot(space.worktreePath!));
  }

  /** Starts the repo's config space with these files copied (or written) in, uncommitted. */
  async function start(
    projectId: string,
    files: { copy?: string[]; write?: { path: string; content: string }[]; note?: string },
  ): Promise<{ id: string; title: string; branch: string }> {
    if (!deps.startSpace) throw new StruktError('UNAVAILABLE', 'Spaces start in the engine.');
    const root = rootOf(projectId);
    const repo = await deps.repoConfig.status({ projectId });
    // The config was committed on a strukt/config branch no space has open: open that branch.
    const on = repo.branch.committedOn;
    const reopen = on && isConfigBranch(on) && !deps.branchInUse?.(root, on) ? on : null;
    const started = await deps.startSpace({
      projectId,
      title: CONFIG_SPACE_TITLE,
      ...(reopen ? { fromBranch: reopen } : { branch: repo.branch.suggested }),
      brief: `${configSpaceBrief(path.basename(root))}${files.note ? `\n${files.note}` : ''}`,
      ...(files.copy?.length ? { copy: files.copy } : {}),
      ...(files.write?.length ? { write: files.write } : {}),
    });
    deps.events.append({
      type: 'config_space.started',
      subjectType: 'space',
      subjectId: started.id,
      data: { projectId, branch: started.branch, files: files.copy ?? files.write?.map((w) => w.path) ?? [] },
    });
    return started;
  }

  async function sync(): Promise<ConfigSpaceChange[]> {
    const out: ConfigSpaceChange[] = [];
    for (const space of deps.spaces.list({})) {
      if (space.kind !== 'config' || CLOSED.has(space.status) || !ready(space)) continue;
      let root: string;
      try {
        root = rootOf(space.projectId);
      } catch {
        continue;
      }
      const tree = space.worktreePath!;
      const now = snapshot(tree);
      const before = seen.get(space.id);
      seen.set(space.id, now);
      if (!before) continue;
      const changed = [...new Set([...before.keys(), ...now.keys()])].filter(
        (p) => before.get(p) !== now.get(p),
      );
      if (!changed.length) continue;
      const mirrored: string[] = [];
      const clashes = conflicts.get(space.id) ?? new Set<string>();
      for (const p of changed) {
        clashes.delete(p);
        if (deps.heldForDashboard?.(space.id, rel(p))) continue;
        const there = readIn(tree, p);
        const here = readIn(root, p);
        if (same(here, there)) continue;
        const key = `${space.id}:${p}`;
        const hereHash = here === null ? null : contentHash(here);
        const committed = await fileAt(root, 'HEAD', rel(p)).catch(() => null);
        const head = committed === null ? null : Buffer.from(committed, 'utf8');
        // The main checkout's file is as the repo has it, or as last mirrored: safe to replace.
        const free =
          same(here, head) ||
          (synced.has(key) && synced.get(key) === hereHash) ||
          (before.has(p) ? before.get(p) === hereHash : here === null);
        if (!free) {
          clashes.add(p);
          continue;
        }
        if (writeIn(root, p, there)) {
          synced.set(key, there === null ? null : contentHash(there));
          mirrored.push(p);
        }
      }
      conflicts.set(space.id, clashes);
      const change: ConfigSpaceChange = {
        projectId: space.projectId,
        spaceId: space.id,
        paths: changed,
        mirrored,
        conflicts: changed.filter((p) => clashes.has(p)),
      };
      deps.events.append({
        type: 'repo_config.changed',
        subjectType: 'project',
        subjectId: space.projectId,
        data: {
          projectIds: deps.projects
            .list()
            .filter((p) => p.repoPath === root)
            .map((p) => p.id),
          spaceId: space.id,
          paths: changed,
          mirrored,
          conflicts: change.conflicts,
        },
      });
      listener?.(change);
      out.push(change);
    }
    return out;
  }

  return {
    find,
    status,
    resnap,
    sync,

    /** The open config space to put a change in, or one started with it (dashboard changes). */
    async forChange(
      projectId: string,
      write: { path: string; content: string }[],
      note?: string,
    ): Promise<
      { space: Space; started: false } | { started: true; id: string; title: string; branch: string }
    > {
      const open = find(projectId);
      if (open) {
        if (!ready(open))
          throw new StruktError('CONFLICT', 'The config space is still setting up. Try again in a moment.');
        return { space: open, started: false };
      }
      return { started: true, ...(await start(projectId, { write, ...(note ? { note } : {}) })) };
    },

    /**
     * Adds the main checkout's `.strukt/` changes to the config space, uncommitted, or starts it
     * with them. Only config files: broken ones and `local/` stay out.
     */
    async add(input: z.input<typeof AddToConfigSpaceInput>): Promise<ConfigSpaceAdded> {
      const data = AddToConfigSpaceInput.parse(input);
      const root = rootOf(data.projectId);
      const now = await status({ projectId: data.projectId });
      if (!now.available) throw new StruktError('NOT_FOUND', `${path.basename(root)} isn't on this Mac.`);
      for (const p of data.paths ?? [])
        if (!now.toAdd.includes(p))
          throw new StruktError('INVALID_INPUT', `.strukt/${p} has no change to add.`);
      const files = data.paths ?? now.toAdd;
      if (!files.length)
        throw new StruktError('CONFLICT', 'Nothing to add. The config space has every .strukt/ change.');
      const open = find(data.projectId);
      if (!open) {
        const started = await start(data.projectId, { copy: files.map(rel) });
        return { spaceId: started.id, title: started.title, branch: started.branch, started: true, files };
      }
      if (!ready(open))
        throw new StruktError('CONFLICT', 'The config space is still setting up. Try again in a moment.');
      const tree = open.worktreePath!;
      for (const p of files) {
        const text = readIn(root, p);
        if (!writeIn(tree, p, text))
          throw new StruktError('CONFLICT', `.strukt/${p} is a link in that space.`);
        synced.set(`${open.id}:${p}`, text === null ? null : contentHash(text));
        conflicts.get(open.id)?.delete(p);
      }
      resnap(open);
      deps.events.append({
        type: 'config_space.added',
        subjectType: 'space',
        subjectId: open.id,
        data: { projectId: data.projectId, files },
      });
      return { spaceId: open.id, title: open.title, branch: open.branch, started: false, files };
    },

    /** Makes an open space of the repo its config space, after you confirmed. */
    useAsConfigSpace(input: z.input<typeof UseAsConfigSpaceInput>): { spaceId: string } {
      const { projectId, spaceId } = UseAsConfigSpaceInput.parse(input);
      const root = rootOf(projectId);
      const space = deps.spaces.get(spaceId);
      if (CLOSED.has(space.status) || !sameRepo(space, root))
        throw new StruktError('NOT_FOUND', 'That space is closed, or it isn’t in this project’s repo.');
      const open = find(projectId);
      if (open && open.id !== spaceId)
        throw new StruktError('CONFLICT', `${open.title} is already the config space.`);
      if (!open) deps.spaces.setKind(spaceId, 'config');
      resnap(deps.spaces.get(spaceId));
      deps.events.append({
        type: 'config_space.recognized',
        subjectType: 'space',
        subjectId: spaceId,
        data: { projectId, branch: space.branch, how: 'confirmed' },
      });
      return { spaceId };
    },

    /** Calls back on each change found in a config space. */
    onChange(fn: (change: ConfigSpaceChange) => void): void {
      listener = fn;
    },

    /**
     * Watches each open config space's `.strukt/` (a change syncs after a short pause) and stops
     * watching closed ones, then syncs. The engine runs it every few seconds, which also catches
     * a change a watcher missed.
     */
    async tick(): Promise<ConfigSpaceChange[]> {
      const open = new Set<string>();
      for (const space of deps.spaces.list({})) {
        if (space.kind !== 'config' || CLOSED.has(space.status) || !ready(space)) continue;
        open.add(space.id);
        if (watchers.has(space.id)) continue;
        const dir = path.join(space.worktreePath!, STRUKT_DIR);
        if (!existsSync(dir) || !linkFree(space.worktreePath!, dir)) continue;
        try {
          const entry = { watcher: watch(dir, { recursive: true }), timer: null as NodeJS.Timeout | null };
          entry.watcher.on('change', (_event, name) => {
            if (String(name ?? '').startsWith('local')) return;
            if (entry.timer) clearTimeout(entry.timer);
            entry.timer = setTimeout(() => {
              entry.timer = null;
              void sync().catch(() => undefined);
            }, 300);
          });
          entry.watcher.on('error', () => {
            entry.watcher.close();
            watchers.delete(space.id);
          });
          watchers.set(space.id, entry);
        } catch {
          // Watching isn't possible here: the engine's tick still syncs.
        }
      }
      for (const [id, entry] of watchers)
        if (!open.has(id)) {
          if (entry.timer) clearTimeout(entry.timer);
          entry.watcher.close();
          watchers.delete(id);
          seen.delete(id);
          conflicts.delete(id);
        }
      return sync();
    },

    /** Stops every watcher. */
    stop(): void {
      for (const entry of watchers.values()) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.watcher.close();
      }
      watchers.clear();
    },
  };
}
export type ConfigSpacesService = ReturnType<typeof createConfigSpaces>;
