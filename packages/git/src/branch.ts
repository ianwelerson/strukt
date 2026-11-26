/**
 * Where a space's branch stands against its base: its own commits, how far behind it is, what is
 * uncommitted, and whether the base was force-pushed (D10, D10.6).
 */
import { createHash } from 'node:crypto';
import { git, GitError, gitOk } from './run';

/** `origin/<base>` when the remote-tracking branch exists, else the local branch. */
export async function baseRef(cwd: string, base: string): Promise<string> {
  if (await gitOk(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}^{commit}`], { cwd }))
    return `origin/${base}`;
  return base;
}

export interface BranchState {
  head: string;
  /** What the base was read from (`origin/main`). */
  baseRef: string;
  baseSha: string;
  /** Where the branch and its base meet. */
  mergeBase: string;
  /** The branch's own commits, oldest first. Commits whose change is already in the base aren't. */
  own: string[];
  /** Commits on the branch whose change the base already has (after a force-pushed base). */
  inBase: string[];
  /** Commits on the base the branch doesn't have. */
  behind: number;
  /** Tracked files with uncommitted changes. */
  dirty: string[];
}

const lines = (s: string) => s.split('\n').filter(Boolean);

/** Tracked files that differ from HEAD (staged or not). */
export async function dirtyFiles(cwd: string): Promise<string[]> {
  const out = await git(['status', '--porcelain=v1', '-z', '--untracked-files=no'], { cwd });
  const files: string[] = [];
  const parts = out.split('\0').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]!;
    files.push(rec.slice(3));
    // Renames and copies carry the old path as the next field.
    if (/^[RC]/.test(rec)) i++;
  }
  return files.sort();
}

export async function headSha(cwd: string): Promise<string | null> {
  try {
    return (await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { cwd })).trim() || null;
  } catch (e) {
    if (e instanceof GitError) return null;
    throw e;
  }
}

export async function branchState(cwd: string, base: string): Promise<BranchState> {
  const ref = await baseRef(cwd, base);
  // The reads don't depend on each other: run them at once, so a busy Mac waits for one git
  // call instead of six in a row.
  const [head, baseSha, mergeBaseOut, cherryOut, behindOut, dirty] = await Promise.all([
    git(['rev-parse', 'HEAD'], { cwd }).then((s) => s.trim()),
    git(['rev-parse', `${ref}^{commit}`], { cwd }).then((s) => s.trim()),
    git(['merge-base', 'HEAD', ref], { cwd }).catch(() => ''),
    git(['cherry', ref, 'HEAD'], { cwd }),
    git(['rev-list', '--count', `HEAD..${ref}`], { cwd }),
    dirtyFiles(cwd),
  ]);
  const mergeBase = mergeBaseOut.trim() || baseSha;
  // `git cherry` marks commits whose patch is already upstream with "-".
  const cherry = lines(cherryOut);
  const own = cherry.filter((l) => l.startsWith('+ ')).map((l) => l.slice(2));
  const inBase = cherry.filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
  const behind = Number(behindOut.trim()) || 0;
  return { head, baseRef: ref, baseSha, mergeBase, own, inBase, behind, dirty };
}

/**
 * True when the base was rewritten: the tip Strukt saw before is no longer part of its history.
 * A missing old commit counts as rewritten too.
 */
export async function wasForcePushed(cwd: string, previousSha: string, ref: string): Promise<boolean> {
  if (!/^[0-9a-f]{40}$/.test(previousSha)) return false;
  return !(await gitOk(['merge-base', '--is-ancestor', previousSha, ref], { cwd }));
}

/** One file of a change, as a review saw it. */
export interface FileChange {
  path: string;
  /** Hash of the file's change, independent of line numbers and blob ids. */
  hash: string;
  lines: number;
}

/**
 * Each file the commits `from..to` change, with a hash of its change that stays the same when
 * the same change is replayed on another base (a rebase moves line numbers, not the change).
 */
export async function fileChanges(cwd: string, from: string, to: string): Promise<FileChange[]> {
  const numstat = await git(['diff', '--numstat', '-z', '--no-renames', from, to, '--'], { cwd });
  const files = numstat
    .split('\0')
    .filter(Boolean)
    .map((record) => {
      const [added, deleted, ...rest] = record.split('\t');
      return { path: rest.join('\t'), lines: (Number(added) || 0) + (Number(deleted) || 0) };
    });
  // One diff for all files, split at its file headers, in the same order as the numstat.
  const whole = await git(['diff', '--no-renames', '--unified=1', from, to, '--'], { cwd });
  const sections: string[][] = [];
  for (const line of whole.split('\n')) {
    if (line.startsWith('diff --git ')) sections.push([]);
    sections.at(-1)?.push(line);
  }
  const bodies =
    sections.length === files.length
      ? sections.map((s) => [...(s.at(-1) === '' ? s.slice(0, -1) : s), ''])
      : // A count that doesn't line up: diff each file on its own, as before.
        await Promise.all(
          files.map(async (f) =>
            (await git(['diff', '--no-renames', '--unified=1', from, to, '--', f.path], { cwd })).split('\n'),
          ),
        );
  const out = files.map((f, i) => {
    const body = bodies[i]!.filter((l) => !/^(diff --git|index |@@)/.test(l)).join('\n');
    return { ...f, hash: createHash('sha256').update(body).digest('hex').slice(0, 32) };
  });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** Files changed between two commits (both must exist). */
export async function filesBetween(cwd: string, from: string, to: string): Promise<string[]> {
  if (from === to) return [];
  return lines(await git(['diff', '--name-only', '--no-renames', from, to, '--'], { cwd })).sort();
}

/** Lines added plus removed per file between two commits. */
export async function linesBetween(cwd: string, from: string, to: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  if (from === to) return out;
  const numstat = await git(['diff', '--numstat', '-z', '--no-renames', from, to, '--'], { cwd });
  for (const record of numstat.split('\0').filter(Boolean)) {
    const [added, deleted, ...rest] = record.split('\t');
    out[rest.join('\t')] = (Number(added) || 0) + (Number(deleted) || 0);
  }
  return out;
}

export const commitExists = (cwd: string, sha: string) =>
  /^[0-9a-f]{7,64}$/.test(sha)
    ? gitOk(['cat-file', '-e', `${sha}^{commit}`], { cwd })
    : Promise.resolve(false);

/** Subject and body of the branch's own commits, oldest first. */
export async function commitMessages(cwd: string, shas: readonly string[]): Promise<string[]> {
  if (!shas.length) return [];
  const out = await git(['log', '--no-walk=unsorted', '--format=%B%x00', ...shas, '--'], { cwd });
  return out
    .split('\0')
    .slice(0, shas.length)
    .map((m) => m.trim());
}
