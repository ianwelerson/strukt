/**
 * References (D14.2, D14.5): things outside the repo that a project treats as the truth for how
 * it should look or behave, and that Strukt only reads.
 *
 * - A site is opened in the checks browser. Its role says what it is for: the page the visual
 *   match compares with, or the live page shown as Before in the evidence.
 * - A repo is checked out by Strukt and copied into the spaces that use it (see sync.ts).
 *
 * An environment can switch a reference off or give it another URL or branch.
 */
import {
  asc,
  eq,
  projectReferences,
  REFERENCE_KINDS,
  REFERENCE_ROLES,
  type Database,
  type ReferenceOverride,
  type ReferenceRow,
  type Space,
} from '@strukt/db';
import { newId, parseScreenSizes, StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { EnvironmentsService } from '../environments';
import type { ProjectsService } from '../projects';

export type Reference = ReferenceRow;

/** The roles as the app shows them. */
export const ROLE_LABEL: Record<(typeof REFERENCE_ROLES)[number], string> = {
  source: 'UI source of truth',
  target: 'Visual target',
  context: 'Context only',
  compare: 'Compare before / after',
};

const Url = z.string().trim().min(1).max(2000);
const Override = z
  .object({
    off: z.boolean().optional(),
    src: Url.optional(),
    branch: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

const Fields = {
  name: z.string().trim().min(1).max(80),
  src: Url,
  role: z.enum(REFERENCE_ROLES),
  branch: z.string().trim().min(1).max(200).nullable(),
  folder: z.string().trim().max(500).nullable(),
  run: z.string().trim().max(2000).nullable(),
  copy: z.boolean(),
  sizes: z.string().trim().max(500).nullable(),
  waitFor: z.string().trim().max(500).nullable(),
  notify: z.boolean(),
  envs: z.record(z.string().min(1).max(64), Override),
};

export const ListReferencesInput = z.object({ projectId: z.string().min(1) }).strict();
export const AddReferenceInput = z
  .object({
    projectId: z.string().min(1),
    kind: z.enum(REFERENCE_KINDS),
    name: Fields.name,
    src: Fields.src,
    role: Fields.role.default('context'),
    branch: Fields.branch.optional(),
    folder: Fields.folder.optional(),
    run: Fields.run.optional(),
    copy: Fields.copy.optional(),
    sizes: Fields.sizes.optional(),
    waitFor: Fields.waitFor.optional(),
    notify: Fields.notify.optional(),
    envs: Fields.envs.optional(),
  })
  .strict();
export const UpdateReferenceInput = z
  .object({
    referenceId: z.string().min(1),
    name: Fields.name.optional(),
    src: Fields.src.optional(),
    role: Fields.role.optional(),
    branch: Fields.branch.optional(),
    folder: Fields.folder.optional(),
    run: Fields.run.optional(),
    copy: Fields.copy.optional(),
    sizes: Fields.sizes.optional(),
    waitFor: Fields.waitFor.optional(),
    notify: Fields.notify.optional(),
    envs: Fields.envs.optional(),
  })
  .strict();
export const ReferenceIdInput = z.object({ referenceId: z.string().min(1) }).strict();

const isWebUrl = (s: string) => {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
};

/** A repo source: a clone URL (https, ssh, scp form) or a folder on this Mac. */
const isRepoSource = (s: string) =>
  /^(https?|ssh|git):\/\//.test(s) || /^[\w.-]+@[\w.-]+:[\w./-]+$/.test(s) || s.startsWith('/');

function check(kind: Reference['kind'], fields: Partial<Reference>) {
  if (fields.src !== undefined) {
    if (kind === 'site' && !isWebUrl(fields.src))
      throw new StruktError('INVALID_INPUT', 'A site reference needs an http or https URL.');
    if (kind === 'repo' && !isRepoSource(fields.src))
      throw new StruktError('INVALID_INPUT', 'A repo reference needs a clone URL or a folder on this Mac.');
  }
  for (const o of Object.values(fields.envs ?? {}))
    if (o.src && kind === 'site' && !isWebUrl(o.src))
      throw new StruktError('INVALID_INPUT', 'An environment’s URL for a site must be http or https.');
  if (fields.sizes) {
    try {
      parseScreenSizes(fields.sizes);
    } catch (e) {
      throw new StruktError('INVALID_INPUT', e instanceof Error ? e.message : String(e));
    }
  }
  if (fields.folder && (fields.folder.startsWith('/') || fields.folder.split('/').includes('..')))
    throw new StruktError('INVALID_INPUT', 'The folder is a path inside the repo, like prototypes/web.');
}

/** A reference as one environment sees it: off, or with its overrides applied. */
export interface ResolvedReference extends Reference {
  /** The URL or clone source in this environment. */
  src: string;
  branch: string | null;
}

export function createReferences(deps: {
  database: Database;
  projects: ProjectsService;
  environments: EnvironmentsService;
}) {
  const { database } = deps;
  const { db, events } = database;

  function get(id: string): Reference {
    const row = db.select().from(projectReferences).where(eq(projectReferences.id, id)).get();
    if (!row) throw new StruktError('NOT_FOUND', 'That reference is gone.');
    return row;
  }

  function list(projectId: string): Reference[] {
    return db
      .select()
      .from(projectReferences)
      .where(eq(projectReferences.projectId, projectId))
      .orderBy(asc(projectReferences.createdAt))
      .all();
  }

  /** The references a space uses: its project's, as its environment has them. */
  function forSpace(space: Pick<Space, 'projectId' | 'environmentId'>): ResolvedReference[] {
    const env = deps.environments.resolve(space.projectId, space.environmentId ?? undefined);
    return list(space.projectId).flatMap((r) => {
      const o: ReferenceOverride = (env && r.envs[env.id]) || {};
      if (o.off) return [];
      return [{ ...r, src: o.src ?? r.src, branch: o.branch ?? r.branch }];
    });
  }

  return {
    get,
    list: (input: z.input<typeof ListReferencesInput>) => {
      const { projectId } = ListReferencesInput.parse(input);
      deps.projects.summary(projectId);
      return list(projectId);
    },
    forSpace,
    /** Sites the visual match compares with: the UI source of truth first, then visual targets. */
    visualTargets: (space: Pick<Space, 'projectId' | 'environmentId'>) =>
      forSpace(space)
        .filter((r) => r.kind === 'site' && (r.role === 'source' || r.role === 'target'))
        .sort((a, b) => (a.role === b.role ? 0 : a.role === 'source' ? -1 : 1)),
    /** The live page to compare before and after with, if the project names one. */
    compareSite: (space: Pick<Space, 'projectId' | 'environmentId'>) =>
      forSpace(space).find((r) => r.kind === 'site' && r.role === 'compare'),

    add(input: z.input<typeof AddReferenceInput>): Reference {
      const data = AddReferenceInput.parse(input);
      deps.projects.summary(data.projectId);
      check(data.kind, data as Partial<Reference>);
      const row = db
        .insert(projectReferences)
        .values({
          id: newId('ref'),
          projectId: data.projectId,
          kind: data.kind,
          name: data.name,
          src: data.src,
          role: data.role,
          branch: data.branch ?? (data.kind === 'repo' ? 'main' : null),
          folder: data.folder || null,
          run: data.run || null,
          copy: data.copy ?? data.kind === 'repo',
          sizes: data.sizes || null,
          waitFor: data.waitFor || null,
          notify: data.notify ?? data.kind === 'repo',
          envs: data.envs ?? {},
        })
        .returning()
        .get();
      events.append({
        type: 'reference.added',
        subjectType: 'project',
        subjectId: row.projectId,
        data: { referenceId: row.id, kind: row.kind, role: row.role },
      });
      return row;
    },

    update(input: z.input<typeof UpdateReferenceInput>): Reference {
      const { referenceId, ...patch } = UpdateReferenceInput.parse(input);
      const before = get(referenceId);
      check(before.kind, patch as Partial<Reference>);
      const set: Partial<Reference> = { ...(patch as Partial<Reference>), updatedAt: Date.now() };
      // A new source or branch starts its clone over.
      if ((patch.src && patch.src !== before.src) || (patch.branch && patch.branch !== before.branch))
        set.state = {};
      db.update(projectReferences).set(set).where(eq(projectReferences.id, referenceId)).run();
      events.append({
        type: 'reference.updated',
        subjectType: 'project',
        subjectId: before.projectId,
        data: { referenceId, fields: Object.keys(patch) },
      });
      return get(referenceId);
    },

    remove(input: z.input<typeof ReferenceIdInput>): { removed: true; clone: string | null } {
      const { referenceId } = ReferenceIdInput.parse(input);
      const before = get(referenceId);
      db.delete(projectReferences).where(eq(projectReferences.id, referenceId)).run();
      events.append({
        type: 'reference.removed',
        subjectType: 'project',
        subjectId: before.projectId,
        data: { referenceId },
      });
      return { removed: true, clone: (before.state.clone as string | undefined) ?? null };
    },

    /** Saves what the sync learned (the shared clone, its head, held changes). */
    setState(referenceId: string, state: Reference['state']) {
      db.update(projectReferences).set({ state }).where(eq(projectReferences.id, referenceId)).run();
    },
  };
}
export type ReferencesService = ReturnType<typeof createReferences>;
