/**
 * Pushes through Strukt (D7.8, ADR 0003). Agents never run a raw `git push`; they (or you) ask
 * Strukt to push the space's own branch. Strukt checks:
 *
 * - the worktree is on the space's branch and that branch isn't protected;
 * - local checks passed on that exact commit (recorded by sha, not a flag);
 * - or, when the project has no checks command, that you asked for it: Strukt never pushes such
 *   a space on its own, for an agent or a workflow step (ADR 0007, 9 November 2026);
 * - the remote is the one Strukt has on record for the repo;
 *
 * then pushes that commit by URL with a hardened git config: no hooks, no fsmonitor, only your
 * own credential helpers, and a refusal when the repo's config sets ssh commands, proxies or
 * URL rewrites.
 */
import { and, checkRuns, desc, eq, environments, projects, repos, type Database } from '@strukt/db';
import { GitError, hardenedGit, UnsafeGitConfigError } from '@strukt/git';
import { isProtectedBranch, StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { SpacesService } from '../spaces';
import { checksFailureText, noChecksError, type ActionBy } from '../workflows/checkText';

export const PushSpaceInput = z.object({
  spaceId: z.string().min(1),
  /** Replace the remote branch when it moved (after a rebase). Only ever the space's own. */
  force: z.boolean().default(false),
  /** The commit you were asked about: when the branch moved since, nothing is pushed. */
  expectedSha: z
    .string()
    .regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/)
    .optional(),
});

export interface ChecksRecord {
  /** The commit the checks ran on. */
  sha: string;
  passed: boolean;
  /** What ran, in a few words ("pnpm test, pnpm lint"). */
  summary: string;
  at: number;
}

export interface PushResult {
  sha: string;
  branch: string;
  remoteUrl: string;
  forced: boolean;
}

const CHECKS_EVENT = 'space.checks_recorded';
const short = (sha: string) => sha.slice(0, 7);
/** A git command that exits non-zero counts as no answer; anything else (unsafe config) stops. */
const gitFailed = (e: unknown): string => {
  if (e instanceof GitError) return '';
  throw e;
};

export interface PushesOptions {
  /**
   * The code host's sign-in for an https remote (the one Strukt cloned or published it with),
   * or null to use only your own git credential helpers.
   */
  signIn?: (remoteUrl: string) => Promise<{ username: string; password: string } | null>;
  /** Whether the project has a checks command. Without the answer, every project has. */
  hasChecks?: (projectId: string) => boolean;
}

/**
 * `-c` settings and environment that hand git a sign-in over https for one command, with the
 * password only in that process's environment.
 */
function signInArgs(auth: { username: string; password: string } | null): {
  args: string[];
  env: Record<string, string>;
} {
  if (!auth) return { args: [], env: {} };
  return {
    args: [
      '-c',
      'credential.helper=',
      '-c',
      'credential.helper=!f() { test "$1" = get || exit 0; echo "username=$STRUKT_GIT_USERNAME"; echo "password=$STRUKT_GIT_PASSWORD"; }; f',
    ],
    env: { STRUKT_GIT_USERNAME: auth.username, STRUKT_GIT_PASSWORD: auth.password },
  };
}

export function createPushes(database: Database, spaces: SpacesService, options: PushesOptions = {}) {
  const { db, events } = database;

  function lastChecks(spaceId: string): ChecksRecord | undefined {
    const row = events
      .list({ types: [CHECKS_EVENT], subjectType: 'space', subjectId: spaceId, limit: 10_000 })
      .at(-1);
    if (!row) return undefined;
    const d = row.data as Record<string, unknown>;
    return { sha: String(d.sha), passed: d.passed === true, summary: String(d.summary ?? ''), at: row.at };
  }

  function repoOf(projectId: string) {
    const row = db
      .select({ remoteUrl: repos.remoteUrl, defaultBranch: repos.defaultBranch })
      .from(projects)
      .innerJoin(repos, eq(projects.repoId, repos.id))
      .where(eq(projects.id, projectId))
      .get();
    if (!row) throw new StruktError('NOT_FOUND', 'This space’s project is gone.');
    const bases = db
      .select({ base: environments.baseBranch })
      .from(environments)
      .where(and(eq(environments.projectId, projectId)))
      .all()
      .map((e) => e.base);
    return { ...row, bases };
  }

  return {
    /**
     * Records the result of local checks on a commit. Called by Strukt's own check runner,
     * never by an agent.
     */
    recordChecks(spaceId: string, record: { sha: string; passed: boolean; summary?: string }): ChecksRecord {
      spaces.get(spaceId);
      if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(record.sha))
        throw new StruktError('INVALID_INPUT', 'Checks are recorded against a full commit id.');
      const row = events.append({
        type: CHECKS_EVENT,
        subjectType: 'space',
        subjectId: spaceId,
        data: { sha: record.sha, passed: record.passed, summary: record.summary ?? '' },
      });
      return { sha: record.sha, passed: record.passed, summary: record.summary ?? '', at: row.at };
    },

    lastChecks,

    /**
     * Pushes the space's branch at its current commit, after the checks above. `by` is who asked:
     * a project with no checks pushes only when you did.
     */
    async push(input: z.input<typeof PushSpaceInput>, by: ActionBy = 'strukt'): Promise<PushResult> {
      const { spaceId, force, expectedSha } = PushSpaceInput.parse(input);
      const space = spaces.get(spaceId);
      const checked = options.hasChecks?.(space.projectId) ?? true;
      if (!checked && by !== 'you') throw noChecksError();
      const cwd = space.worktreePath;
      if (!cwd) throw new StruktError('CONFLICT', 'This space has no folder yet.');
      const repo = repoOf(space.projectId);
      const branch = space.branch;
      if (branch === space.base || isProtectedBranch(branch, [...repo.bases, repo.defaultBranch]))
        throw new StruktError(
          'CONFLICT',
          `${branch} is a protected branch. Strukt only pushes a space's own branch.`,
        );

      const run = (args: string[]) => hardenedGit(args, { cwd, timeoutMs: 120_000 });
      try {
        const current = (await run(['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(gitFailed)).trim();
        if (current !== branch)
          throw new StruktError(
            'CONFLICT',
            current
              ? `The space is on ${current}, not its branch ${branch}. Switch back before pushing.`
              : `The space isn't on a branch. Switch back to ${branch} before pushing.`,
          );
        const sha = (await run(['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
        if (expectedSha && sha !== expectedSha)
          throw new StruktError(
            'CONFLICT',
            `The branch moved to ${short(sha)} after the push of ${short(expectedSha)} was approved. Nothing was pushed. Ask again.`,
          );
        const checks = checked ? lastChecks(spaceId) : undefined;
        if (checked && (!checks || checks.sha !== sha))
          throw new StruktError(
            'CONFLICT',
            `Local checks haven't run on ${short(sha)} yet. Run them, then push.`,
            { details: { sha, checkedSha: checks?.sha ?? null } },
          );
        if (checks && !checks.passed) {
          const failed = db
            .select()
            .from(checkRuns)
            .where(and(eq(checkRuns.spaceId, spaceId), eq(checkRuns.sha, sha)))
            .orderBy(desc(checkRuns.createdAt))
            .get();
          throw new StruktError(
            'CONFLICT',
            failed
              ? checksFailureText(sha, failed, 'Fix it and commit, then push.')
              : `Local checks failed on ${short(sha)}. Fix them, then push.`,
            { details: { sha, ...(failed ? { runId: failed.id } : {}) } },
          );
        }

        const configured = (await run(['config', '--get', 'remote.origin.url']).catch(gitFailed)).trim();
        const remoteUrl = repo.remoteUrl ?? configured;
        if (!remoteUrl) throw new StruktError('CONFLICT', 'This repo has no remote to push to.');
        if (remoteUrl.startsWith('-') || /[\0\n]/.test(remoteUrl))
          throw new StruktError('CONFLICT', "The repo's remote address isn't one Strukt can push to.");
        if (repo.remoteUrl && configured && configured !== repo.remoteUrl)
          throw new StruktError(
            'CONFLICT',
            `origin points to ${configured}, not the project's remote ${repo.remoteUrl}. Strukt won't push there.`,
          );

        // Over https, the code host's sign-in Strukt cloned or published with. Over ssh, yours.
        const sign = signInArgs(
          /^https:\/\//i.test(remoteUrl) && options.signIn
            ? await options.signIn(remoteUrl).catch(() => null)
            : null,
        );
        const signed = (args: string[]) =>
          hardenedGit([...sign.args, ...args], {
            cwd,
            timeoutMs: 120_000,
            env: { ...process.env, ...sign.env },
          });
        const ref = `refs/heads/${branch}`;
        const args = ['push', '--porcelain', '--no-verify'];
        if (force) {
          // Lease on what the remote has now, so a push someone else made isn't lost silently.
          const remoteSha = (await signed(['ls-remote', remoteUrl, ref])).split(/\s/)[0] ?? '';
          args.push(`--force-with-lease=${ref}:${remoteSha}`);
        }
        args.push(remoteUrl, `${sha}:${ref}`);
        await signed(args);
        await run(['update-ref', `refs/remotes/origin/${branch}`, sha]).catch(gitFailed);
        events.append({
          type: 'space.pushed',
          subjectType: 'space',
          subjectId: spaceId,
          data: { sha, branch, forced: force, ...(checked ? {} : { withoutChecks: true }) },
        });
        return { sha, branch, remoteUrl, forced: force };
      } catch (e) {
        if (e instanceof StruktError) throw e;
        if (e instanceof UnsafeGitConfigError) throw new StruktError('CONFLICT', e.message, { cause: e });
        if (e instanceof GitError)
          throw new StruktError(
            'UNAVAILABLE',
            `The push didn't go through: ${e.stderr.trim() || 'git failed'}`,
            {
              cause: e,
            },
          );
        throw e;
      }
    },
  };
}
export type PushesService = ReturnType<typeof createPushes>;
