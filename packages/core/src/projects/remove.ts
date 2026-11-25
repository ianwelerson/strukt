/**
 * Removing a project from Strukt (R3-6): never from disk or git. First a check of what would be
 * left only on this Mac (uncommitted changes, branches no remote has, stashes), with the space
 * branches Strukt can push for you. Then, after you confirm, each of its spaces is archived the
 * usual way (uncommitted work saved in the repo, branch kept, folder removed) and the project is
 * forgotten. The repo, its branches and its `.strukt/` stay as they are.
 */
import { eq, projects, repos, type Database, type Space } from '@strukt/db';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { ProjectsService } from '../projects';
import { scanUnpushed, type DirtyFolder, type UnpushedBranch } from './unpushed';

export const ProjectRemovalInput = z.object({ projectId: z.string().min(1) }).strict();
export const RemoveProjectInput = z
  .object({
    projectId: z.string().min(1),
    /** You saw what stays and what goes, and said yes. */
    confirmed: z.literal(true),
  })
  .strict();

export interface RemovalBranch extends UnpushedBranch {
  /** The space whose branch it is, or null for a branch of the main checkout. */
  spaceId: string | null;
  spaceTitle: string | null;
  /** Strukt can push it for you (a space's own branch, through its checks). */
  pushable: boolean;
  /** Why it can't be pushed from here, when it can't. */
  why: string | null;
}

export interface RemovalCheck {
  projectId: string;
  name: string;
  repoPath: string;
  /** Other projects use the same repo: its branches outside this project's spaces aren't listed. */
  sharedRepo: boolean;
  spaces: {
    /** Spaces that get archived. */
    open: { id: string; title: string; branch: string; folder: string | null }[];
    archived: number;
    /** Spaces that are working now: stop them first. */
    busy: { id: string; title: string }[];
  };
  dirty: (DirtyFolder & { kind: 'main' | 'space' })[];
  branches: RemovalBranch[];
  stashes: number;
  hasRemote: boolean;
  /** Nothing would be left only on this Mac. */
  clean: boolean;
}

export interface ProjectRemoved {
  projectId: string;
  name: string;
  repoPath: string;
  /** Spaces archived now. */
  archived: number;
}

export interface ProjectRemovalDeps {
  database: Database;
  projects: Pick<ProjectsService, 'summary' | 'list'>;
  spaces: {
    list(input: { includeArchived?: boolean; projectId?: string }): Space[];
    archive(input: { spaceId: string }): Promise<Space>;
    settled(spaceId: string): Promise<Space>;
  };
  /** Whether an AI turn runs in the space now. */
  isBusy?: (spaceId: string) => boolean;
  /** Closes the cards about the project, like a removed workflow's, once it is forgotten. */
  inbox?: { closeForProject(projectId: string): number };
}

const busy = (deps: ProjectRemovalDeps, s: Space) =>
  s.status === 'setting_up' || deps.isBusy?.(s.id) === true;

export function createProjectRemoval(deps: ProjectRemovalDeps) {
  const { database } = deps;
  const spacesOf = (projectId: string) =>
    deps.spaces.list({ includeArchived: true }).filter((s) => s.projectId === projectId);

  return {
    /** What would be left only on this Mac if the project went, and what Strukt can push. Reads only. */
    async check(input: z.input<typeof ProjectRemovalInput>): Promise<RemovalCheck> {
      const { projectId } = ProjectRemovalInput.parse(input);
      const project = deps.projects.summary(projectId);
      const root = project.repoPath;
      const mine = spacesOf(projectId);
      const open = mine.filter((s) => s.status !== 'archived');
      const sharedRepo = deps.projects.list().some((p) => p.id !== projectId && p.repoPath === root);
      // Branches of other projects' spaces in a shared repo are theirs, not this project's.
      const theirs = new Set(
        sharedRepo
          ? deps.spaces
              .list({ includeArchived: true })
              .filter((s) => s.projectId !== projectId)
              .map((s) => s.branch)
          : [],
      );
      const ours = new Set(mine.map((s) => s.branch));
      const include = (b: string) => (sharedRepo ? ours.has(b) && !theirs.has(b) : true);
      const folders = [
        { path: root, label: project.name, spaceId: null },
        ...open
          .filter((s) => s.worktreePath)
          .map((s) => ({ path: s.worktreePath!, label: s.title, spaceId: s.id })),
      ];
      const scan = await scanUnpushed(root, folders, include);
      const byBranch = new Map(mine.map((s) => [s.branch, s]));
      const branches: RemovalBranch[] = scan.branches.map((b) => {
        const space = byBranch.get(b.name) ?? null;
        const why = !scan.hasRemote
          ? 'The repo has no remote.'
          : !space
            ? 'Not a space’s branch. Push it yourself from the repo.'
            : space.status === 'archived' || !space.worktreePath
              ? 'Its space is archived. Restore it to push from Strukt.'
              : null;
        return { ...b, spaceId: space?.id ?? null, spaceTitle: space?.title ?? null, pushable: !why, why };
      });
      const dirty = scan.dirty.map((d) => ({
        ...d,
        kind: d.spaceId ? ('space' as const) : ('main' as const),
      }));
      return {
        projectId,
        name: project.name,
        repoPath: root,
        sharedRepo,
        spaces: {
          open: open.map((s) => ({ id: s.id, title: s.title, branch: s.branch, folder: s.worktreePath })),
          archived: mine.length - open.length,
          busy: open.filter((s) => busy(deps, s)).map((s) => ({ id: s.id, title: s.title })),
        },
        dirty,
        branches,
        stashes: scan.stashes,
        hasRemote: scan.hasRemote,
        clean: !dirty.length && !branches.length && !scan.stashes,
      };
    },

    /**
     * Archives the project's open spaces (their uncommitted work is saved in the repo, branches
     * stay, folders go) and forgets the project. Nothing in the repo is deleted.
     */
    async remove(input: z.input<typeof RemoveProjectInput>): Promise<ProjectRemoved> {
      const { projectId } = RemoveProjectInput.parse(input);
      const project = deps.projects.summary(projectId);
      const open = spacesOf(projectId).filter((s) => s.status !== 'archived');
      const working = open.filter((s) => busy(deps, s));
      if (working.length)
        throw new StruktError(
          'CONFLICT',
          `${working.map((s) => s.title).join(', ')} ${working.length === 1 ? 'is' : 'are'} still working. Stop ${working.length === 1 ? 'it' : 'them'} first, then remove the project.`,
        );
      for (const s of open) {
        await deps.spaces.archive({ spaceId: s.id });
        // The folder is removed in the background: wait, so nothing touches a forgotten space.
        await deps.spaces.settled(s.id).catch(() => undefined);
      }
      database.transaction(() => {
        const row = database.db.select().from(projects).where(eq(projects.id, projectId)).get();
        if (!row) return;
        database.db.delete(projects).where(eq(projects.id, projectId)).run();
        const left = database.db.select().from(projects).where(eq(projects.repoId, row.repoId)).all();
        if (!left.length) database.db.delete(repos).where(eq(repos.id, row.repoId)).run();
        database.events.append({
          type: 'project.removed',
          subjectType: 'project',
          subjectId: projectId,
          data: { name: project.name, repoPath: project.repoPath, archived: open.length },
        });
      });
      // Its spaces' cards went with them. Cards about the project itself would point nowhere.
      deps.inbox?.closeForProject(projectId);
      return { projectId, name: project.name, repoPath: project.repoPath, archived: open.length };
    },
  };
}
export type ProjectRemovalService = ReturnType<typeof createProjectRemoval>;
