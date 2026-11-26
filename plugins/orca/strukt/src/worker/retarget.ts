// Moving a stacked branch onto the base of the branch it built on, once that one merged (Strukt's
// retarget): rebase without the merged branch's commits, force-push with a lease, and change the
// PR's base with the GitHub CLI. Conflicts abort the rebase, so nothing changes.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (await run('git', args, { cwd, timeout: 120_000, env: { ...process.env, GIT_EDITOR: 'true' } })).stdout;

export async function moveOnto(o: {
  path: string;
  branch: string;
  /** The merged branch it was built on. */
  from: string;
  /** That branch's base, which it moves onto. */
  to: string;
}): Promise<{ pushed: boolean; pr: boolean }> {
  if ((await git(o.path, 'status', '--porcelain')).trim())
    throw new Error('It has uncommitted changes. Commit or discard them first.');
  await git(o.path, 'fetch', '--quiet', 'origin', o.to).catch(() => '');
  const onto = await git(o.path, 'rev-parse', '--verify', '--quiet', `origin/${o.to}`).then(
    () => `origin/${o.to}`,
    () => o.to,
  );
  try {
    await git(o.path, 'rebase', '--quiet', '--onto', onto, o.from);
  } catch {
    await git(o.path, 'rebase', '--abort').catch(() => '');
    throw new Error(`Rebasing onto ${o.to} hits conflicts. Nothing changed. Ask its agent to resolve them.`);
  }
  const pushed = await git(o.path, 'push', '--quiet', '--force-with-lease', 'origin', o.branch).then(
    () => true,
    () => false,
  );
  const pr = pushed
    ? await run('gh', ['pr', 'edit', o.branch, '--base', o.to], { cwd: o.path, timeout: 30_000 }).then(
        () => true,
        () => false,
      )
    : false;
  return { pushed, pr };
}
