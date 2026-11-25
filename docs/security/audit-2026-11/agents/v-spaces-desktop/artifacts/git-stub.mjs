import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
// Simulates `git worktree add` materializing a base branch whose committed tree has symlinks.
export const branchNameFor = (t) => 'feat-' + t.toLowerCase().replace(/[^a-z0-9]+/g, '-');
export async function fetchBranch() {}
export async function remoteBranchExists() {
  return false;
}
export async function excludeFromGit() {}
export async function addWorktree(_repo, { path: wt }) {
  const plan = globalThis.__WT_PLAN;
  mkdirSync(wt, { recursive: true });
  for (const [rel, kind, val] of plan) {
    const p = path.join(wt, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    if (kind === 'link') symlinkSync(val, p);
    else writeFileSync(p, val);
  }
  return { reused: false };
}
