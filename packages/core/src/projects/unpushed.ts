/**
 * What would be left only on this Mac: uncommitted changes in a repo's checkouts, local branches
 * with commits no remote has, and stashes. Read before a project is removed from Strukt, so you
 * can push or keep what matters first. Only reads; never fetches, commits or pushes.
 */
import { git } from '@strukt/git';

/** A checkout to look at: the main checkout or a space's folder. */
export interface ScanFolder {
  path: string;
  /** What to call it: the project's name for the main checkout, the space's title for a space. */
  label: string;
  spaceId: string | null;
}

/** A checkout with changes that aren't committed. */
export interface DirtyFolder extends ScanFolder {
  /** How many files changed (tracked and untracked). */
  count: number;
  /** The first few, as git names them. */
  files: string[];
}

/** A local branch with commits that no remote has. */
export interface UnpushedBranch {
  name: string;
  /** Commits on it that no remote branch has. */
  ahead: number;
  /** Its branch on the remote, like `origin/fix-login`, or null when it was never pushed. */
  remote: string | null;
  /** The checkout that has it open, if any. */
  folder: string | null;
}

export interface UnpushedScan {
  dirty: DirtyFolder[];
  branches: UnpushedBranch[];
  /** Stashes in the repo (shared by every checkout of it). */
  stashes: number;
  /** Whether the repo has any remote at all. */
  hasRemote: boolean;
}

const MAX_FILES = 8;
const run = (args: string[], cwd: string) => git(args, { cwd, timeoutMs: 20_000 }).catch(() => null);
const count = async (args: string[], cwd: string) => Number((await run(args, cwd))?.trim() ?? 0) || 0;

/** Branch name → the folder of the checkout that has it open. */
async function openBranches(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const text = (await run(['worktree', 'list', '--porcelain'], root)) ?? '';
  let folder: string | null = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('worktree ')) folder = line.slice('worktree '.length);
    else if (line.startsWith('branch refs/heads/') && folder)
      out.set(line.slice('branch refs/heads/'.length), folder);
  }
  return out;
}

async function dirtyIn(folder: ScanFolder): Promise<DirtyFolder | null> {
  const text = await run(['status', '--porcelain', '--untracked-files=normal', '--no-renames'], folder.path);
  if (text === null) return null;
  const files = text
    .split('\n')
    .filter(Boolean)
    .map((l) => l.slice(3).replace(/^"|"$/g, ''));
  return files.length ? { ...folder, count: files.length, files: files.slice(0, MAX_FILES) } : null;
}

/**
 * Looks at a repo and its checkouts. `include` keeps only the branches that matter here (a repo
 * shared by several projects keeps the other projects' space branches out).
 */
export async function scanUnpushed(
  root: string,
  folders: readonly ScanFolder[],
  include: (branch: string) => boolean = () => true,
): Promise<UnpushedScan> {
  const dirty = (await Promise.all(folders.map(dirtyIn))).filter((d): d is DirtyFolder => d !== null);
  const hasRemote = Boolean((await run(['remote'], root))?.trim());
  const open = await openBranches(root);
  const refs =
    (await run(['for-each-ref', '--format=%(refname:short)%00%(upstream:short)', 'refs/heads'], root)) ?? '';
  const branches: UnpushedBranch[] = [];
  for (const line of refs.split('\n').filter(Boolean)) {
    const [name = '', upstream = ''] = line.split('\0');
    if (!name || !include(name)) continue;
    // Its remote branch: origin/<name>, or the upstream it pushes to under the same name.
    const sameName = upstream && upstream.endsWith(`/${name}`) ? upstream : null;
    const remote =
      (await run(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`], root)) !== null
        ? `origin/${name}`
        : sameName;
    // What would be lost: commits on it that no remote branch has.
    const ahead = await count(['rev-list', '--count', `refs/heads/${name}`, '--not', '--remotes'], root);
    if (ahead > 0) branches.push({ name, ahead, remote, folder: open.get(name) ?? null });
  }
  const stashes = ((await run(['stash', 'list'], root)) ?? '').split('\n').filter(Boolean).length;
  return { dirty, branches, stashes, hasRemote };
}
