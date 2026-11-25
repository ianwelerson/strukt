import { mkdirSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
// Stand-in for `git worktree add`: writes the committed tree (blobs and mode-120000 symlinks with
// their stored relative target text) into the new worktree folder. excludeFromGit really writes to
// the common git dir's info/exclude (outside the worktree), simulated by appending to a fixture file.
export const branchNameFor = (t) => 'b-' + t.toLowerCase().replace(/[^a-z0-9]+/g, '-');
export async function fetchBranch() {}
export async function remoteBranchExists() {
  return false;
}
export async function excludeFromGit(_wt, pattern) {
  appendFileSync(globalThis.__GITDIR_EXCLUDE, pattern + '\n');
}
export async function addWorktree(_repo, { path: wt }) {
  mkdirSync(path.dirname(wt), { recursive: true });
  mkdirSync(wt); // real git requires the folder not to exist
  for (const [rel, kind, val] of globalThis.__TREE) {
    const p = path.join(wt, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    if (kind === 'symlink') symlinkSync(val, p);
    else writeFileSync(p, val);
  }
  return { reused: false };
}
