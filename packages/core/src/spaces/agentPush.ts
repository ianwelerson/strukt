/**
 * How a space's agent gets its branch pushed (D7.8, ADR 0003). A raw `git push` never runs in a
 * space: the guard refuses it and says to use these. `run_checks` runs Strukt's own local checks
 * on the space's commit, the run a push needs. `push_branch` runs them when they haven't passed
 * on that commit yet, asks you in Needs you, then pushes through Strukt's hardened push.
 * `open_draft_pr` asks you to open a draft PR for the pushed branch (ADR 0051): your sign-in to
 * the code host stays with Strukt, and it can only ever open drafts.
 *
 * A checks run the agent did itself in its shell never counts: only Strukt's own runner records
 * a pass (spaces/push.ts), so nothing the agent prints or writes can stand in for one.
 */
import { dirtyFiles, headSha } from '@strukt/git';
import type { HostTool, HostToolResult } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { SpaceApproval } from '../spaceTools';
import type { SpacesService } from '../spaces';
import type { ChecksService } from '../workflows/checks';
import { checksFailureText, NO_CHECKS_REFUSAL } from '../workflows/checkText';
import { BranchName } from '../workflows/prs';
import type { PushesService } from './push';

export const PUSH_TOOL_NAMES = ['run_checks', 'push_branch', 'open_draft_pr'] as const;

export const RunChecksArgs = z.object({}).strict();
export const PushBranchArgs = z
  .object({
    /** Replace the remote branch when it moved (after a rebase). Only ever the space's own. */
    force: z.boolean().optional(),
  })
  .strict();

export const OpenDraftPrArgs = z
  .object({
    title: z.string().trim().min(1).max(256),
    /** Markdown. Strukt keeps the What changed and How to test sections. */
    body: z.string().max(60_000),
    /** The branch to merge into. Default: the space's base. */
    base: BranchName.optional(),
  })
  .strict();

export interface PushToolsDeps {
  spaces: Pick<SpacesService, 'get'>;
  checks: Pick<ChecksService, 'start' | 'finished' | 'forSha'>;
  pushes: Pick<PushesService, 'push'>;
  /** Whether the project has a checks command. */
  hasChecks: (projectId: string) => boolean;
  /**
   * Why the agent can't push this space (no checks), raising the Ready to push card for you, or
   * null when it can. Default: the plain refusal when `hasChecks` says no.
   */
  refusal?: (spaceId: string) => string | null;
  /** An approval card in the space's Needs you. */
  approve: SpaceApproval;
  /** Asks you to open a draft PR and waits (PrsService.agentOpenDraft). No tool without it. */
  openDraft?: (
    spaceId: string,
    input: { title: string; body: string; base?: string },
  ) => Promise<HostToolResult>;
}

const short = (sha: string) => sha.slice(0, 7);
const bad = (text: string): HostToolResult => ({ text, isError: true });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The note on uncommitted changes: checks and pushes take the commit, not the working tree. */
async function uncommittedNote(cwd: string): Promise<string> {
  const dirty = await dirtyFiles(cwd).catch(() => []);
  return dirty.length
    ? ` ${dirty.length} uncommitted ${dirty.length === 1 ? 'file is' : 'files are'} not part of it. Commit them first if they belong in the push.`
    : '';
}

/**
 * Strukt's checks on the space's current commit: the run already there when it passed or is
 * running, else a new one. Resolves when it ended.
 */
async function checksOnHead(spaceId: string, d: PushToolsDeps) {
  const space = d.spaces.get(spaceId);
  if (!space.worktreePath) throw new StruktError('CONFLICT', 'This space has no folder yet.');
  const sha = await headSha(space.worktreePath);
  if (!sha) throw new StruktError('CONFLICT', 'This space has no commit yet. Commit, then run the checks.');
  const known = d.checks.forSha(spaceId, sha);
  const run =
    known && ['passed', 'queued', 'running'].includes(known.status) ? known : await d.checks.start(spaceId);
  return { space, sha, run: await d.checks.finished(run.id) };
}

/** The tools for one space. */
export function pushTools(spaceId: string, d: PushToolsDeps): HostTool[] {
  const openDraft = d.openDraft;
  return [
    {
      name: 'run_checks',
      description:
        "Runs the project's local checks through Strukt on this space's last commit and waits for " +
        'the result. A pass here is what lets Strukt push that commit. Checks you run yourself in ' +
        'the shell do not count.',
      input: RunChecksArgs,
      readOnly: true,
      run: async () => {
        try {
          const space = d.spaces.get(spaceId);
          if (!d.hasChecks(space.projectId)) return bad(NO_CHECKS_REFUSAL);
          const { sha, run } = await checksOnHead(spaceId, d);
          const note = await uncommittedNote(space.worktreePath!);
          if (run.status === 'passed')
            return {
              text: `Checks passed on ${short(sha)}. Call push_branch to push it.${note}`,
            };
          return bad(checksFailureText(sha, run, `Fix it, commit, then call run_checks again.${note}`));
        } catch (e) {
          return bad(message(e));
        }
      },
    },
    {
      name: 'push_branch',
      description:
        "Pushes this space's branch at its last commit through Strukt. Runs the project's checks " +
        "first when they haven't passed on that commit, then asks the user. Use it instead of git " +
        'push, which never runs in a space. Set `force` only after a rebase.',
      input: PushBranchArgs,
      readOnly: false,
      run: async (args) => {
        const p = PushBranchArgs.safeParse(args ?? {});
        if (!p.success) return bad('Give `force` as true or false, or nothing.');
        const force = p.data.force === true;
        try {
          const space = d.spaces.get(spaceId);
          if (!d.hasChecks(space.projectId)) return bad(d.refusal?.(spaceId) ?? NO_CHECKS_REFUSAL);
          const { sha, run } = await checksOnHead(spaceId, d);
          if (run.status !== 'passed')
            return bad(checksFailureText(sha, run, 'Nothing was pushed. Fix it, commit, then push again.'));
          const answer = await d.approve({
            title: `Push ${space.branch}?`,
            body: force
              ? `The agent asks to replace the remote ${space.branch} with ${short(sha)}, after a rebase. The checks passed on it.`
              : `The agent asks to push ${short(sha)}. The checks passed on it.`,
            detail: `${space.branch} at ${short(sha)}${force ? ', replacing the remote branch safely' : ''}`,
          });
          if (!answer.allow)
            return {
              text: `Not pushed. The user declined.${answer.message ? ` They said: ${answer.message}` : ''}`,
            };
          // Exactly the commit on the card, or nothing.
          const result = await d.pushes.push({ spaceId, force, expectedSha: sha }, 'strukt');
          const note = await uncommittedNote(space.worktreePath!);
          return { text: `Pushed ${result.branch} at ${short(result.sha)}.${note}` };
        } catch (e) {
          return bad(message(e));
        }
      },
    },
    ...(openDraft
      ? [
          {
            name: 'open_draft_pr',
            description:
              "Opens a draft PR for this space's branch through Strukt, after the user says yes in " +
              'Needs you, and waits for the answer. Push first with push_branch. Give a title and a ' +
              'markdown body with "## What changed" and "## How to test" (Strukt adds what is missing). ' +
              "base defaults to the space's base. Use it instead of gh pr create, which has no sign-in " +
              'in a space. It only opens drafts: marking ready and merging stay with the user.',
            input: OpenDraftPrArgs,
            readOnly: false,
            run: async (args: Record<string, unknown>): Promise<HostToolResult> => {
              const p = OpenDraftPrArgs.safeParse(args ?? {});
              if (!p.success)
                return bad('Give a title and a body. base is optional and is a branch name, like main.');
              return openDraft(spaceId, {
                title: p.data.title,
                body: p.data.body,
                ...(p.data.base ? { base: p.data.base } : {}),
              });
            },
          } satisfies HostTool,
        ]
      : []),
  ];
}
