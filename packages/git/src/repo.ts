import { git, gitOk } from './run';

export interface RepoInfo {
  root: string;
  defaultBranch: string;
  remoteUrl?: string;
  currentBranch?: string;
}

/** Details about the repository at `path`, or undefined when it isn't a git repository. */
export async function repoInfo(path: string): Promise<RepoInfo | undefined> {
  if (!(await gitOk(['rev-parse', '--is-inside-work-tree'], { cwd: path }))) return undefined;
  const root = (await git(['rev-parse', '--show-toplevel'], { cwd: path })).trim();
  const remoteUrl =
    (await git(['remote', 'get-url', 'origin'], { cwd: root }).catch(() => '')).trim() || undefined;
  const head = (
    await git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { cwd: root }).catch(
      () => '',
    )
  )
    .trim()
    .replace(/^origin\//, '');
  const currentBranch =
    (await git(['branch', '--show-current'], { cwd: root }).catch(() => '')).trim() || undefined;
  const defaultBranch = head || (await localDefault(root)) || currentBranch || 'main';
  return { root, defaultBranch, remoteUrl, currentBranch };
}

async function localDefault(root: string): Promise<string | undefined> {
  for (const name of ['main', 'master']) if (await branchExists(root, name)) return name;
  return undefined;
}

export const branchExists = (repo: string, name: string) =>
  gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], { cwd: repo });

export const remoteBranchExists = (repo: string, name: string, remote = 'origin') =>
  gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/${remote}/${name}`], { cwd: repo });

export interface BranchRef {
  name: string;
  /** Found as refs/remotes/origin/<name> rather than a local branch. */
  remote: boolean;
}

/** Local branches and origin's branches (without origin/HEAD), each name once, local first. */
export async function listBranches(repo: string, remote = 'origin'): Promise<BranchRef[]> {
  const out = await git(['for-each-ref', '--format=%(refname)', 'refs/heads', `refs/remotes/${remote}`], {
    cwd: repo,
  });
  const seen = new Map<string, BranchRef>();
  for (const ref of out.split('\n').filter(Boolean)) {
    if (ref.startsWith('refs/heads/')) seen.set(ref.slice(11), { name: ref.slice(11), remote: false });
  }
  const prefix = `refs/remotes/${remote}/`;
  for (const ref of out.split('\n').filter(Boolean)) {
    if (!ref.startsWith(prefix)) continue;
    const name = ref.slice(prefix.length);
    if (name !== 'HEAD' && !seen.has(name)) seen.set(name, { name, remote: true });
  }
  return [...seen.values()];
}

export interface DatedBranch extends BranchRef {
  /** When its last commit was made (ms). */
  at: number;
  /** Its last commit's subject. */
  subject: string;
}

/** Branches here and on the remote, newest commit first; a local branch hides its remote copy. */
export async function listBranchesByDate(repo: string, remote = 'origin'): Promise<DatedBranch[]> {
  const out = await git(
    [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname)%00%(committerdate:unix)%00%(contents:subject)',
      'refs/heads',
      `refs/remotes/${remote}`,
    ],
    { cwd: repo },
  );
  const seen = new Map<string, DatedBranch>();
  const prefix = `refs/remotes/${remote}/`;
  for (const line of out.split('\n').filter(Boolean)) {
    const [ref = '', when = '0', subject = ''] = line.split('\0');
    const local = ref.startsWith('refs/heads/');
    const name = local ? ref.slice(11) : ref.startsWith(prefix) ? ref.slice(prefix.length) : '';
    if (!name || name === 'HEAD') continue;
    const prev = seen.get(name);
    if (prev && !prev.remote) continue;
    if (prev && !local) continue;
    seen.set(name, { name, remote: !local, at: Number(when) * 1000, subject });
  }
  return [...seen.values()].sort((a, b) => b.at - a.at);
}

/** The commit a ref points at, or undefined when it doesn't exist. */
export async function resolveRef(repo: string, ref: string): Promise<string | undefined> {
  if (!ref || ref.startsWith('-')) return undefined;
  const out = await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: repo }).catch(
    () => '',
  );
  return out.trim() || undefined;
}

/** True when `ancestor` is reachable from `ref` (it was merged into it). */
export const isAncestor = async (repo: string, ancestor: string, ref: string) =>
  !ancestor.startsWith('-') &&
  !ref.startsWith('-') &&
  gitOk(['merge-base', '--is-ancestor', ancestor, ref], { cwd: repo });

/** True when git accepts `name` as a branch name. */
export const isValidBranchName = (repo: string, name: string) =>
  name.length > 0 && !name.startsWith('-') && gitOk(['check-ref-format', '--branch', name], { cwd: repo });

/** Fetches just one branch from the remote, which is all a new space needs. */
export async function fetchBranch(repo: string, branch: string, remote = 'origin'): Promise<void> {
  await git(['fetch', '--no-tags', remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], {
    cwd: repo,
    timeoutMs: 300_000,
  });
}

/** A readable branch name for a space: "hbr-12-yearly-price" or "pricing-toggle". */
export function branchNameFor(title: string, ticket?: string): string {
  const slug = (s: string) =>
    s
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  const words = slug(title).split('-').filter(Boolean).slice(0, 5).join('-');
  const name = [ticket ? slug(ticket) : '', words].filter(Boolean).join('-').slice(0, 60).replace(/-+$/, '');
  return name || 'space';
}
