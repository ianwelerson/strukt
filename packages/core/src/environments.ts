import {
  and,
  asc,
  eq,
  environments,
  inboxItems,
  isNull,
  type Database,
  type Environment,
  type Project,
} from '@strukt/db';
import { isAncestor, isValidBranchName, listBranches, resolveRef } from '@strukt/git';
import { newId, StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { ProjectsService } from './projects';
import { LONG_LIVED_BRANCH } from './projects/detect';

const Text = (max: number) => z.string().max(max);
const Fields = {
  name: z.string().trim().min(1).max(60),
  baseBranch: z.string().trim().min(1).max(200),
  url: Text(2000).nullable(),
  queryParams: z.record(z.string().max(200), z.string().max(2000)),
  previewUrlTemplate: Text(2000).nullable(),
  cmsWorkspace: Text(200).nullable(),
  referenceRepos: z.array(z.string().min(1).max(1024)).max(16),
  notes: Text(20_000),
  matchWords: z.array(z.string().trim().min(1).max(60)).max(64),
  featureToggle: Text(200).nullable(),
  useForNew: z.boolean(),
  longLived: z.boolean(),
  /** The workflow new spaces in this environment follow; null for the project's default. */
  workflowId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .nullable(),
};

export const ListEnvironmentsInput = z.object({ projectId: z.string().min(1) });

export const AddEnvironmentInput = z
  .object({
    projectId: z.string().min(1),
    name: Fields.name,
    baseBranch: Fields.baseBranch,
    url: Fields.url.optional(),
    queryParams: Fields.queryParams.optional(),
    previewUrlTemplate: Fields.previewUrlTemplate.optional(),
    cmsWorkspace: Fields.cmsWorkspace.optional(),
    referenceRepos: Fields.referenceRepos.optional(),
    notes: Fields.notes.optional(),
    matchWords: Fields.matchWords.optional(),
    featureToggle: Fields.featureToggle.optional(),
    useForNew: Fields.useForNew.optional(),
    longLived: Fields.longLived.optional(),
    workflowId: Fields.workflowId.optional(),
  })
  .strict();
export type AddEnvironmentInput = z.input<typeof AddEnvironmentInput>;

export const UpdateEnvironmentInput = z
  .object({
    environmentId: z.string().min(1),
    name: Fields.name.optional(),
    baseBranch: Fields.baseBranch.optional(),
    url: Fields.url.optional(),
    queryParams: Fields.queryParams.optional(),
    previewUrlTemplate: Fields.previewUrlTemplate.optional(),
    cmsWorkspace: Fields.cmsWorkspace.optional(),
    referenceRepos: Fields.referenceRepos.optional(),
    notes: Fields.notes.optional(),
    matchWords: Fields.matchWords.optional(),
    featureToggle: Fields.featureToggle.optional(),
    useForNew: Fields.useForNew.optional(),
    longLived: Fields.longLived.optional(),
    workflowId: Fields.workflowId.optional(),
  })
  .strict();
export type UpdateEnvironmentInput = z.input<typeof UpdateEnvironmentInput>;

export const EnvironmentIdInput = z.object({ environmentId: z.string().min(1) });

/** A branch that looks like a long-lived environment, not one yet. */
export interface EnvironmentSuggestion {
  branch: string;
  /** Only on origin, not checked out here. */
  remote: boolean;
}

/** An environment whose long-lived branch was merged or deleted: keep it or remove it. */
export interface GoneEnvironment {
  environment: Environment;
  reason: 'merged' | 'deleted';
}

/**
 * Environments: Main by default (the repo's default branch), plus any you add. Each overrides
 * the project's base branch, URL, preview link, reference repos and notes for spaces made in it.
 */
export function createEnvironments(database: Database, projects: ProjectsService) {
  const { db } = database;

  function get(id: string): Environment {
    const row = db.select().from(environments).where(eq(environments.id, id)).get();
    if (!row) throw new StruktError('NOT_FOUND', `No environment with id ${id}.`);
    return row;
  }

  function list(projectId: string): Environment[] {
    return db
      .select()
      .from(environments)
      .where(eq(environments.projectId, projectId))
      .orderBy(asc(environments.createdAt), asc(environments.name))
      .all();
  }

  async function checkBranch(projectId: string, branch: string): Promise<void> {
    const repo = projects.summary(projectId).repoPath;
    if (!(await Promise.resolve(isValidBranchName(repo, branch)).catch(() => false)))
      throw new StruktError('INVALID_INPUT', `${branch} is not a valid branch name.`);
  }

  function assertFreeName(projectId: string, name: string, except?: string) {
    const clash = list(projectId).find((e) => e.name.toLowerCase() === name.toLowerCase() && e.id !== except);
    if (clash)
      throw new StruktError('CONFLICT', `This project already has an environment called ${clash.name}.`);
  }

  /** Only one environment per project is used for new work. */
  function clearUseForNew(projectId: string, except: string) {
    for (const e of list(projectId))
      if (e.useForNew && e.id !== except)
        db.update(environments)
          .set({ useForNew: false, updatedAt: Date.now() })
          .where(eq(environments.id, e.id))
          .run();
  }

  function addMain(project: Project, defaultBranch: string): void {
    if (list(project.id).length) return;
    const env = db
      .insert(environments)
      .values({
        id: newId('env'),
        projectId: project.id,
        name: 'Main',
        baseBranch: defaultBranch,
        useForNew: true,
      })
      .returning()
      .get();
    database.events.append({
      type: 'environment.added',
      subjectType: 'environment',
      subjectId: env.id,
      data: { projectId: project.id, name: env.name, baseBranch: env.baseBranch },
    });
  }

  // Every new project starts with Main.
  projects.onProjectAdded(addMain);

  function answerInbox(environmentId: string, answer: 'removed' | 'kept') {
    const open = db
      .select()
      .from(inboxItems)
      .where(and(eq(inboxItems.kind, 'confirm'), eq(inboxItems.state, 'open')))
      .all()
      .filter(
        (i) =>
          i.payload.environmentId === environmentId ||
          (Array.isArray(i.payload.environmentIds) && i.payload.environmentIds.includes(environmentId)),
      );
    for (const item of open)
      db.update(inboxItems)
        .set({ state: 'answered', payload: { ...item.payload, answer }, updatedAt: Date.now() })
        .where(eq(inboxItems.id, item.id))
        .run();
  }

  return {
    get,
    list: (input: z.input<typeof ListEnvironmentsInput>) => {
      const { projectId } = ListEnvironmentsInput.parse(input);
      projects.summary(projectId);
      return list(projectId);
    },

    /** The environment a new space uses: the one you picked, else the one marked for new work. */
    resolve(projectId: string, environmentId?: string): Environment | undefined {
      if (environmentId) {
        const env = get(environmentId);
        if (env.projectId !== projectId)
          throw new StruktError('INVALID_INPUT', 'That environment belongs to another project.');
        return env;
      }
      const all = list(projectId);
      return all.find((e) => e.useForNew) ?? all[0];
    },

    async add(input: AddEnvironmentInput): Promise<Environment> {
      const data = AddEnvironmentInput.parse(input);
      projects.summary(data.projectId);
      assertFreeName(data.projectId, data.name);
      await checkBranch(data.projectId, data.baseBranch);
      return database.transaction(() => {
        const env = db
          .insert(environments)
          .values({ id: newId('env'), ...data })
          .returning()
          .get();
        if (env.useForNew) clearUseForNew(env.projectId, env.id);
        database.events.append({
          type: 'environment.added',
          subjectType: 'environment',
          subjectId: env.id,
          data: { projectId: env.projectId, name: env.name, baseBranch: env.baseBranch },
        });
        return env;
      });
    },

    async update(input: UpdateEnvironmentInput): Promise<Environment> {
      const { environmentId, ...changes } = UpdateEnvironmentInput.parse(input);
      const before = get(environmentId);
      if (changes.name) assertFreeName(before.projectId, changes.name, environmentId);
      if (changes.baseBranch) await checkBranch(before.projectId, changes.baseBranch);
      if (changes.useForNew === false && before.useForNew)
        throw new StruktError('CONFLICT', 'Pick another environment for new work instead.');
      return database.transaction(() => {
        const env = db
          .update(environments)
          .set({
            ...changes,
            // A new base branch is a fresh start: ask again if it goes away.
            ...(changes.baseBranch && changes.baseBranch !== before.baseBranch
              ? { branchGoneAt: null, keptAt: null }
              : {}),
            updatedAt: Date.now(),
          })
          .where(eq(environments.id, environmentId))
          .returning()
          .get()!;
        if (env.useForNew) clearUseForNew(env.projectId, env.id);
        database.events.append({
          type: 'environment.updated',
          subjectType: 'environment',
          subjectId: env.id,
          data: { fields: Object.keys(changes) },
        });
        return env;
      });
    },

    /** Removes an environment. Its spaces stay, based on the branch they already have. */
    remove(input: z.input<typeof EnvironmentIdInput>): { removed: true } {
      const env = get(EnvironmentIdInput.parse(input).environmentId);
      const all = list(env.projectId);
      if (all.length === 1) throw new StruktError('CONFLICT', 'A project needs at least one environment.');
      database.transaction(() => {
        db.delete(environments).where(eq(environments.id, env.id)).run();
        if (env.useForNew) {
          const next = all.find((e) => e.id !== env.id)!;
          db.update(environments)
            .set({ useForNew: true, updatedAt: Date.now() })
            .where(eq(environments.id, next.id))
            .run();
        }
        answerInbox(env.id, 'removed');
        database.events.append({
          type: 'environment.removed',
          subjectType: 'environment',
          subjectId: env.id,
          data: { projectId: env.projectId, name: env.name },
        });
      });
      return { removed: true };
    },

    /** Keeps an environment whose branch went away. You won't be asked about it again. */
    keep(input: z.input<typeof EnvironmentIdInput>): Environment {
      const env = get(EnvironmentIdInput.parse(input).environmentId);
      return database.transaction(() => {
        const kept = db
          .update(environments)
          .set({ keptAt: Date.now(), branchGoneAt: null, updatedAt: Date.now() })
          .where(eq(environments.id, env.id))
          .returning()
          .get()!;
        answerInbox(env.id, 'kept');
        database.events.append({ type: 'environment.kept', subjectType: 'environment', subjectId: env.id });
        return kept;
      });
    },

    /**
     * Acts on the answer to a gone-branch card: Remove (0) or Keep (1) for each environment it
     * covers. Returns whether the card was one of these.
     */
    answered(cardId: string, choice: number | undefined): boolean {
      const row = db.select().from(inboxItems).where(eq(inboxItems.id, cardId)).get();
      const ids = Array.isArray(row?.payload.environmentIds)
        ? (row.payload.environmentIds as string[])
        : typeof row?.payload.environmentId === 'string'
          ? [row.payload.environmentId]
          : [];
      if (!row || !ids.length || choice === undefined) return false;
      for (const environmentId of ids) {
        try {
          if (choice === 0) this.remove({ environmentId });
          else this.keep({ environmentId });
        } catch {
          // Gone already, or the project's only environment: it stays.
        }
      }
      return true;
    },

    /** Branches in the repo that look long-lived (staging, develop, release/…) and aren't environments yet. */
    async suggest(input: z.input<typeof ListEnvironmentsInput>): Promise<EnvironmentSuggestion[]> {
      const { projectId } = ListEnvironmentsInput.parse(input);
      const project = projects.summary(projectId);
      const taken = new Set(list(projectId).map((e) => e.baseBranch));
      const branches = await listBranches(project.repoPath).catch(() => []);
      return branches
        .filter(
          (b) => LONG_LIVED_BRANCH.test(b.name) && b.name !== project.defaultBranch && !taken.has(b.name),
        )
        .map((b) => ({ branch: b.name, remote: b.remote }))
        .sort((a, b) => a.branch.localeCompare(b.branch));
    },

    /** Environments whose branch went away and that wait for your answer. */
    gone(): Environment[] {
      return db
        .select()
        .from(environments)
        .where(and(eq(environments.longLived, true), isNull(environments.keptAt)))
        .all()
        .filter((e) => e.branchGoneAt !== null);
    },

    /**
     * Finds long-lived environments whose branch was merged into the default branch or deleted
     * (here and on origin) and asks once: remove it or keep it. Uses refs already fetched.
     */
    async checkBranches(): Promise<GoneEnvironment[]> {
      const found: GoneEnvironment[] = [];
      const candidates = db
        .select()
        .from(environments)
        .where(
          and(
            eq(environments.longLived, true),
            isNull(environments.keptAt),
            isNull(environments.branchGoneAt),
          ),
        )
        .all();
      // One question per repo and branch: every project of a monorepo has its own copy of an
      // environment like Staging, and they all go (or stay) together.
      const groups = new Map<string, { envs: typeof candidates; reason: GoneEnvironment['reason'] }>();
      for (const env of candidates) {
        const project = projects.summary(env.projectId);
        const repo = project.repoPath;
        if (env.baseBranch === project.defaultBranch) continue;
        const key = `${repo}\0${env.baseBranch}`;
        const seen = groups.get(key);
        if (seen) {
          seen.envs.push(env);
          continue;
        }
        const tip =
          (await resolveRef(repo, `refs/remotes/origin/${env.baseBranch}`)) ??
          (await resolveRef(repo, `refs/heads/${env.baseBranch}`));
        let reason: GoneEnvironment['reason'] | undefined;
        if (!tip) reason = 'deleted';
        else {
          const main =
            (await resolveRef(repo, `refs/remotes/origin/${project.defaultBranch}`)) ??
            (await resolveRef(repo, `refs/heads/${project.defaultBranch}`));
          // Merged: its tip is part of the default branch (and isn't simply the same commit).
          if (main && tip !== main && (await isAncestor(repo, tip, main))) reason = 'merged';
        }
        if (reason) groups.set(key, { envs: [env], reason });
      }
      const openCards = db
        .select()
        .from(inboxItems)
        .where(and(eq(inboxItems.kind, 'confirm'), eq(inboxItems.state, 'open')))
        .all();
      for (const { envs, reason } of groups.values()) {
        const first = envs[0]!;
        const ids = envs.map((e) => e.id);
        const asked = openCards.some((c) =>
          ids.some(
            (id) =>
              c.payload.environmentId === id ||
              (Array.isArray(c.payload.environmentIds) && c.payload.environmentIds.includes(id)),
          ),
        );
        const many = envs.length > 1 ? ` from ${envs.length} projects` : '';
        database.transaction(() => {
          for (const env of envs) {
            const updated = db
              .update(environments)
              .set({ branchGoneAt: Date.now(), updatedAt: Date.now() })
              .where(eq(environments.id, env.id))
              .returning()
              .get()!;
            database.events.append({
              type: 'environment.branch_gone',
              subjectType: 'environment',
              subjectId: env.id,
              data: { branch: env.baseBranch, reason },
            });
            found.push({ environment: updated, reason });
          }
          if (asked) return;
          db.insert(inboxItems)
            .values({
              id: newId('inb'),
              kind: 'confirm',
              title: `${first.baseBranch} was ${reason}. Remove the ${first.name} environment${many} or keep it?`,
              payload: {
                environmentId: first.id,
                environmentIds: ids,
                projectId: first.projectId,
                reason,
                options: [{ label: 'Remove' }, { label: 'Keep' }],
              },
            })
            .run();
        });
      }
      return found;
    },
  };
}
export type EnvironmentsService = ReturnType<typeof createEnvironments>;
