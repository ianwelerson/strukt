import {
  ChangeDashboardInput,
  createDashboardBuilder,
  ProposeDashboardInput,
  SampleSourceInput,
  SurveyServersInput,
  type DashboardBuilder,
} from '@strukt/core';
import { StruktError } from '@strukt/shared';
import { procedure, router, type ApiContext } from './trpc';

const builderOf = (ctx: ApiContext): DashboardBuilder => {
  if (!ctx.dashboards)
    throw new StruktError('UNAVAILABLE', 'Dashboards are built by the engine, and there is none here.');
  const { dashboardFiles, appDashboardFiles, dashboardSpaces } = ctx.core;
  return createDashboardBuilder({
    dashboards: ctx.dashboards,
    files: {
      // A change waiting in a space is the one to change further (ADR 0032).
      get: (projectId, id) =>
        projectId === null
          ? appDashboardFiles.get(id)
          : (dashboardSpaces.specInSpace(projectId, id) ?? dashboardFiles.get(projectId, id)),
      save: (projectId, spec) =>
        projectId === null ? appDashboardFiles.save(spec) : dashboardFiles.save(projectId, spec),
      // You confirmed the change card: a structural change to a committed dashboard goes in a space.
      saveChange: async (projectId, spec) => {
        const out = await dashboardSpaces.save({
          projectId,
          spec: spec as unknown as Record<string, unknown>,
          confirmed: true,
        });
        return { spec: out.spec, space: out.space };
      },
    },
  });
};

/**
 * Building and changing dashboards with AI (D18.7): the project chat's tools. Reads look at
 * the catalog and sample one read-only call; building and changing show a card first (its
 * content comes from the matching preview) and save only after you confirm it.
 */
export const dashboardBuilderRouter = router({
  catalog: procedure
    .meta({
      tier: 'read',
      title: 'Show the dashboard catalog',
      description:
        'Shows the widgets a dashboard can use with their props, the spec’s shape and the rules for building one.',
      ui: 'project/chat',
      cli: 'dashboard-builder catalog',
    })
    .query(({ ctx }) => builderOf(ctx).catalog()),
  survey: procedure
    .meta({
      tier: 'read',
      title: 'Survey servers for a dashboard',
      description:
        'Lists every tool of the servers grouped by what it reads, samples the read-only ones that need no arguments once each, and suggests one view per piece of data and a few comparisons. Saves nothing.',
      ui: 'project/chat',
      cli: 'dashboard-builder survey',
    })
    .input(SurveyServersInput)
    .query(({ ctx, input }) => builderOf(ctx).survey(input)),
  sample: procedure
    .meta({
      tier: 'read',
      title: 'Sample a dashboard source',
      description:
        'Runs one read-only MCP call once and shows its first rows as the source reads them. Saves nothing. A tool marked destructive is refused, and one not marked read-only unless you allowed that exact call on a dashboard.',
      ui: 'project/chat',
      cli: 'dashboard-builder sample',
    })
    .input(SampleSourceInput)
    .query(({ ctx, input }) => builderOf(ctx).sample(input)),
  preview: procedure
    .meta({
      tier: 'read',
      title: 'Check a proposed dashboard',
      description:
        'Checks a whole dashboard spec, samples each source once and works out each widget’s rows. Saves nothing.',
      ui: 'project/chat',
      cli: 'dashboard-builder preview',
    })
    .input(ProposeDashboardInput)
    .query(({ ctx, input }) => builderOf(ctx).preview(input)),
  previewChange: procedure
    .meta({
      tier: 'read',
      title: 'Check a proposed dashboard change',
      description:
        'Applies a change to a dashboard without saving it and shows the widgets it adds, removes and changes, sampled once.',
      ui: 'project/chat',
      cli: 'dashboard-builder preview-change',
    })
    .input(ChangeDashboardInput)
    .query(({ ctx, input }) => builderOf(ctx).previewChange(input)),
  build: procedure
    .meta({
      tier: 'confirm',
      title: 'Build a dashboard',
      description:
        'Saves a new dashboard (a project’s in its repo’s .strukt/dashboards, an app dashboard on this Mac) and lets the daemon refresh exactly its read-only calls.',
      ui: 'project/chat',
      cli: 'dashboard-builder build',
      card: 'dashboardBuilder.preview',
    })
    .input(ProposeDashboardInput)
    .mutation(({ ctx, input }) => builderOf(ctx).build(input)),
  change: procedure
    .meta({
      tier: 'confirm',
      title: 'Change a dashboard',
      description:
        'Adds, removes or changes widgets and sources of a dashboard and lets the daemon refresh its read-only calls as they are now.',
      ui: 'project/chat',
      cli: 'dashboard-builder change',
      card: 'dashboardBuilder.previewChange',
    })
    .input(ChangeDashboardInput)
    .mutation(({ ctx, input }) => builderOf(ctx).change(input)),
});
