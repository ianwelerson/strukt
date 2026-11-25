/**
 * Git hooks in spaces: which spaces' hooks won't run, and the fix. A space whose `core.hooksPath`
 * folder is missing (husky's gitignored `.husky/_`) commits with no hooks and no message, so
 * Strukt says so in the space, in Setup and health and to the agent.
 */
import { copyHooksFolder, hooksProblem } from '@strukt/git';
import { StruktError } from '@strukt/shared';
import type { Space } from '@strukt/db';

export interface SpaceHooks {
  spaceId: string;
  /** The folder git looks for and the space doesn't have, or null when hooks run. */
  missing: string | null;
  /** The main checkout has the folder, so Set up hooks can copy it. */
  canFix: boolean;
}

/** The line the space, Setup and health and the agent show. */
export const hooksMissingText = (missing: string) =>
  `Git hooks won't run in this space: ${missing} is missing`;

export interface SpaceHooksDeps {
  spaces: { get(id: string): Space; list(input?: { includeArchived?: boolean }): Space[] };
  repoOf(projectId: string): string;
}

export function createSpaceHooks(deps: SpaceHooksDeps) {
  async function status(input: { spaceId: string }): Promise<SpaceHooks> {
    const space = deps.spaces.get(input.spaceId);
    if (!space.worktreePath || space.status === 'archived')
      return { spaceId: space.id, missing: null, canFix: false };
    const problem = await hooksProblem(space.worktreePath, deps.repoOf(space.projectId)).catch(() => null);
    return { spaceId: space.id, missing: problem?.path ?? null, canFix: Boolean(problem?.from) };
  }

  return {
    status,
    /** Every open space whose hooks won't run. */
    async problems(): Promise<SpaceHooks[]> {
      const open = deps.spaces.list().filter((s) => s.worktreePath && s.status !== 'archived');
      const all = await Promise.all(open.map((s) => status({ spaceId: s.id })));
      return all.filter((h) => h.missing);
    },
    /**
     * Copies the missing hooks folder from the main checkout. Runs nothing from the space, whose
     * files an agent may have changed.
     */
    async fix(input: { spaceId: string }): Promise<SpaceHooks> {
      const space = deps.spaces.get(input.spaceId);
      if (!space.worktreePath) throw new StruktError('CONFLICT', 'This space has no folder yet.');
      const problem = await hooksProblem(space.worktreePath, deps.repoOf(space.projectId));
      if (!problem) return status(input);
      if (!(await copyHooksFolder(space.worktreePath, problem)))
        throw new StruktError(
          'CONFLICT',
          `${problem.path} isn't in the main checkout either. Run the project's setup in the space terminal, then check again.`,
        );
      return status(input);
    },
  };
}

export type SpaceHooksService = ReturnType<typeof createSpaceHooks>;
