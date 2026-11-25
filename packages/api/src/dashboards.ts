import {
  AllowUnmarkedInput,
  DashboardInput,
  ListDashboardsInput,
  SetViewInput,
  UnmarkedCallInput,
  type DashboardsService,
} from '@strukt/core';
import { SourceSchema, StruktError } from '@strukt/shared';
import { z } from 'zod';
import { dashboardFilesRouter } from './dashboards-files';
import { dashboardChangesRouter, dashboardRepoRouter } from './dashboards-sharing';
import { procedure, router, type ApiContext } from './trpc';

export const TestSourceInput = z.strictObject({
  projectId: z.string().min(1).max(64).nullable().default(null),
  source: SourceSchema,
  vars: z.record(z.string(), z.union([z.string().max(200), z.number(), z.boolean()])).optional(),
});

const serviceOf = (ctx: ApiContext): DashboardsService => {
  if (!ctx.dashboards)
    throw new StruktError('UNAVAILABLE', 'Dashboards are refreshed by the engine, and there is none here.');
  return ctx.dashboards;
};

/**
 * Dashboards (D18.5): a project's (or the app's) dashboards with their latest results. Refresh
 * makes only read-only MCP calls you confirmed and spends no AI tokens.
 */
export const dashboardsRouter = router({
  list: procedure
    .meta({
      tier: 'read',
      title: 'List dashboards',
      description:
        "Lists a project's dashboards, or the app's, with how old their data is and what needs you.",
      ui: 'projects/dashboards',
      cli: 'dashboards list',
    })
    .input(ListDashboardsInput)
    .query(({ ctx, input }) => (ctx.dashboards ? ctx.dashboards.list(input) : [])),
  get: procedure
    .meta({
      tier: 'read',
      title: 'Show a dashboard',
      description:
        "Shows a dashboard's widgets with their latest rows from this Mac's cache, each with its data age and any problem. Calls nothing.",
      ui: 'projects/dashboards',
      cli: 'dashboards get',
    })
    .input(DashboardInput)
    .query(({ ctx, input }) => serviceOf(ctx).get(input)),
  refresh: procedure
    .meta({
      tier: 'confirm',
      title: 'Refresh a dashboard',
      description:
        "Runs the dashboard's confirmed read-only calls now, whatever their interval, and shows the new rows. Spends no AI tokens.",
      ui: 'projects/dashboards',
      cli: 'dashboards refresh',
    })
    .input(DashboardInput)
    .mutation(({ ctx, input }) => serviceOf(ctx).refresh(input)),
  approve: procedure
    .meta({
      tier: 'confirm',
      title: "Confirm a dashboard's calls",
      description: 'Lets the engine refresh the dashboard with its read-only calls as they are now.',
      ui: 'projects/dashboards',
      cli: 'dashboards approve',
    })
    .input(DashboardInput)
    .mutation(({ ctx, input }) => serviceOf(ctx).approve(input)),
  setView: procedure
    .meta({
      tier: 'confirm',
      title: 'Change a dashboard’s range or filter',
      description:
        "Sets your own value for a control in the dashboard's range and filter bar, kept on this Mac. Null puts it back to the dashboard's default. The spec and its approvals stay as they are.",
      ui: 'projects/dashboards',
      cli: 'dashboards set-view',
    })
    .input(SetViewInput)
    .mutation(({ ctx, input }) => serviceOf(ctx).setView(input)),
  unmarkedCall: procedure
    .meta({
      tier: 'read',
      title: 'Show a call of a tool not marked read-only',
      description:
        "Shows a dashboard source's exact call of a tool its server doesn't mark read-only: the server, tool, arguments, the tool's marks and the hash you would allow. Calls nothing.",
      ui: 'projects/dashboards',
      cli: 'dashboards unmarked-call',
    })
    .input(UnmarkedCallInput)
    .query(({ ctx, input }) => serviceOf(ctx).unmarkedCall(input)),
  allowUnmarked: procedure
    .meta({
      tier: 'confirm',
      title: 'Allow a call of a tool not marked read-only',
      description:
        "Lets refresh make one source's exact call of a tool its server doesn't mark read-only, the call you were shown by its hash. A changed call or tool asks again. A destructive tool is never called.",
      ui: 'projects/dashboards',
      cli: 'dashboards allow-unmarked',
    })
    .input(AllowUnmarkedInput)
    .mutation(({ ctx, input }) => serviceOf(ctx).allowUnmarked(input)),
  test: procedure
    .meta({
      tier: 'confirm',
      title: 'Test a dashboard source',
      description:
        'Runs one read-only source once and shows the rows it gives, saving nothing. Spends no AI tokens.',
      ui: 'projects/dashboards',
      cli: 'dashboards test',
    })
    .input(TestSourceInput)
    .mutation(({ ctx, input }) => serviceOf(ctx).test(input)),
  /** The spec files in the repo's .strukt/dashboards/ (D18.8). */
  files: dashboardFilesRouter,
  changes: dashboardChangesRouter,
  repo: dashboardRepoRouter,
});
