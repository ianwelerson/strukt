import { CopyDashboardInput, createDashboardCopier } from '@strukt/core';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';
import { procedure, router, type ApiContext } from './trpc';

/**
 * Dashboard spec files: a project's `.strukt/dashboards/<id>.json` (D18.8), or with
 * `projectId: null` Home's app dashboards in Strukt's data folder, `<data>/dashboards/` (D18.9).
 * List, save and remove. Saving checks the spec; a project's file is then a change you review
 * and commit in Saved in the repo, an app dashboard stays on this Mac (and goes with Settings
 * export). Values and refresh live in the engine (D18.5).
 */

const DashboardId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/, 'Not a dashboard id');
/** A project's id, or null for the app's dashboards (Home). */
const Scope = z.string().min(1).max(64).nullable().default(null);

export const ListDashboardFilesInput = z.object({ projectId: Scope });
export const SaveDashboardFileInput = z.object({
  projectId: Scope,
  /** The whole spec; checked against the dashboard spec before it is written. */
  spec: z.record(z.string(), z.unknown()),
  /** A new dashboard: refuse to write over a file that is already there. */
  create: z.boolean().optional(),
});
export const RemoveDashboardFileInput = z.object({ projectId: Scope, id: DashboardId });

/** The files of one scope: a project's repo, or the app's data folder. */
function filesOf(ctx: ApiContext, projectId: string | null) {
  const { dashboardFiles, appDashboardFiles } = ctx.core;
  if (projectId === null)
    return {
      list: () => appDashboardFiles.list(),
      save: (spec: unknown) => appDashboardFiles.save(spec),
      remove: (id: string) => appDashboardFiles.remove(id),
      where: 'in Home',
    };
  return {
    list: () => dashboardFiles.list(projectId),
    save: (spec: unknown) => dashboardFiles.save(projectId, spec),
    remove: (id: string) => dashboardFiles.remove(projectId, id),
    where: 'in this project',
  };
}

/** Both scopes' files, for a copy from one into the other. */
const copierOf = (ctx: ApiContext) =>
  createDashboardCopier({
    get: (projectId, id) =>
      projectId === null ? ctx.core.appDashboardFiles.get(id) : ctx.core.dashboardFiles.get(projectId, id),
    ids: (projectId) =>
      filesOf(ctx, projectId)
        .list()
        .map((f) => f.id),
    save: (projectId, spec) => filesOf(ctx, projectId).save(spec),
  });

export const dashboardFilesRouter = router({
  list: procedure
    .meta({
      tier: 'read',
      title: 'List dashboard files',
      description:
        "Lists a project's dashboard files in .strukt/dashboards/, or with no project Home's app dashboards on this Mac, with each spec or why it can't be used.",
      ui: 'projects/dashboards',
      cli: 'dashboards files list',
    })
    .input(ListDashboardFilesInput)
    .query(async ({ ctx, input }) => {
      const files = filesOf(ctx, input.projectId).list();
      if (input.projectId === null) return files;
      // Which ones are committed: a structural change to those goes in a space (ADR 0032).
      const committed = await ctx.core.dashboardSpaces.committedIds(input.projectId);
      return files.map((f) => ({ ...f, committed: committed.has(f.id) }));
    }),
  save: procedure
    .meta({
      tier: 'confirm',
      title: 'Save a dashboard',
      description:
        "Checks a dashboard spec and writes it: a project's to .strukt/dashboards/<id>.json (it shows in Saved in the repo until you commit it), an app dashboard to Strukt's data folder on this Mac.",
      ui: 'projects/dashboards',
      cli: 'dashboards files save',
    })
    .input(SaveDashboardFileInput)
    .mutation(async ({ ctx, input }) => {
      const files = filesOf(ctx, input.projectId);
      const id = typeof input.spec.id === 'string' ? input.spec.id : '';
      if (input.create && files.list().some((d) => d.id === id))
        throw new StruktError('CONFLICT', `A dashboard named ${id} is already ${files.where}.`);
      // A structural change to a committed dashboard never lands in the main checkout (ADR 0032).
      if (
        input.projectId !== null &&
        (await ctx.core.dashboardSpaces.needsSpace(input.projectId, input.spec))
      )
        throw new StruktError(
          'CONFLICT',
          `This changes what ${id} shows, so it goes in a space for review. Save it with strukt dashboards changes save.`,
        );
      return files.save(input.spec);
    }),
  remove: procedure
    .meta({
      tier: 'confirm',
      title: 'Delete a dashboard',
      description:
        "Deletes a dashboard's file: a project's from .strukt/dashboards/ (Saved in the repo shows it as removed until you commit), an app dashboard from this Mac.",
      ui: 'projects/dashboards',
      cli: 'dashboards files remove',
    })
    .input(RemoveDashboardFileInput)
    .mutation(async ({ ctx, input }) => {
      filesOf(ctx, input.projectId).remove(input.id);
      // Its builder chat goes with it.
      await ctx.home?.forgetBuilder(input.projectId, input.id);
      return { ok: true as const };
    }),
  copy: procedure
    .meta({
      tier: 'confirm',
      title: 'Copy a dashboard',
      description:
        "Copies a project's dashboard into Home, or one of Home's into a project, under a free id. Into Home, each source names the project whose server it reads. A project's copy is written to .strukt/dashboards/ and shows in Saved in the repo. The copy's calls wait for you to confirm them.",
      ui: 'projects/dashboards',
      cli: 'dashboards copy',
    })
    .input(CopyDashboardInput)
    .mutation(({ ctx, input }) => copierOf(ctx).copy(input)),
});
