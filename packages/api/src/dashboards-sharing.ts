import {
  CommitDashboardChangeInput,
  ConnectHomeRepoInput,
  DashboardChangesInput,
  DisconnectHomeRepoInput,
  HomeDashboardInput,
  ResolveHomeChangeInput,
  SaveDashboardChangeInput,
} from '@strukt/core';
import { procedure, router } from './trpc';

/**
 * Sharing dashboards (ADR 0032). A project's committed dashboard takes a structural change in a
 * space, to commit and open as a draft PR there. Home's dashboards can live in a repo the team
 * connects: each change waits on this Mac until you confirm sharing it, then goes in a draft PR.
 * Strukt never merges, approves or marks a PR ready.
 */
export const dashboardChangesRouter = router({
  list: procedure
    .meta({
      tier: 'read',
      title: 'List dashboard changes in spaces',
      description:
        "Lists the changes to a project's dashboards that wait in a space: the space, its branch, whether it is committed or in a PR, and what changed.",
      ui: 'projects/dashboards',
      cli: 'dashboards changes list',
    })
    .input(DashboardChangesInput)
    .query(({ ctx, input }) => ctx.core.dashboardSpaces.list(input)),
  save: procedure
    .meta({
      tier: 'confirm',
      title: 'Save a dashboard change',
      description:
        "Saves a project's dashboard by the sharing rules: a small edit, or a dashboard not committed yet, goes to the main checkout. A structural change to a committed one goes uncommitted into a space (the one you name, the dashboard's own, or a new one on its own branch) with a brief to commit it.",
      ui: 'projects/dashboards',
      cli: 'dashboards changes save',
    })
    .input(SaveDashboardChangeInput)
    .mutation(({ ctx, input }) => ctx.core.dashboardSpaces.save(input)),
  commit: procedure
    .meta({
      tier: 'confirm',
      title: 'Commit a dashboard change',
      description:
        "Commits only the dashboard's file in the space its change waits in. Never pushes: open the draft PR from the space.",
      ui: 'projects/dashboards',
      cli: 'dashboards changes commit',
    })
    .input(CommitDashboardChangeInput)
    .mutation(({ ctx, input }) => ctx.core.dashboardSpaces.commit(input)),
});

export const dashboardRepoRouter = router({
  status: procedure
    .meta({
      tier: 'read',
      title: 'Show the repo for Home dashboards',
      description:
        "Shows the repo Home's dashboards are shared in, when it was last fetched, and each change of yours that waits on this Mac, in a draft PR or in a conflict.",
      ui: 'home/dashboards',
      cli: 'dashboards repo status',
    })
    .query(({ ctx }) => ctx.core.homeDashboards.status()),
  connect: procedure
    .meta({
      tier: 'confirm',
      title: 'Connect a repo for Home dashboards',
      description:
        "Picks or creates a repo on the code host and clones it into Strukt's data folder, never inside a project. Home's dashboards then come from its default branch. An empty repo gets a first commit with a README. Your dashboards on this Mac wait to be shared.",
      ui: 'home/dashboards',
      cli: 'dashboards repo connect',
    })
    .input(ConnectHomeRepoInput)
    .mutation(({ ctx, input }) => ctx.core.homeDashboards.connect(input, ctx.core.appDashboardFiles.local)),
  disconnect: procedure
    .meta({
      tier: 'confirm',
      title: 'Disconnect the repo for Home dashboards',
      description:
        "Removes the clone and your changes that weren't shared. Home goes back to the dashboards in Strukt's data folder on this Mac. Open PRs stay on the code host.",
      ui: 'home/dashboards',
      cli: 'dashboards repo disconnect',
    })
    .input(DisconnectHomeRepoInput)
    .mutation(({ ctx, input }) => ctx.core.homeDashboards.disconnect(input)),
  fetch: procedure
    .meta({
      tier: 'confirm',
      title: 'Fetch the repo for Home dashboards',
      description:
        "Fetches the repo now. Home's dashboards follow its default branch, a change it has now is cleared, and one it changed too shows as a conflict.",
      ui: 'home/dashboards',
      cli: 'dashboards repo fetch',
    })
    .mutation(({ ctx }) => ctx.core.homeDashboards.fetch()),
  share: procedure
    .meta({
      tier: 'confirm',
      title: 'Share a Home dashboard change',
      description:
        'Commits your change to one of Home’s dashboards on its own branch, pushes it and opens a draft PR. A change already in review gets one more commit on its branch. Never merges, approves or marks the PR ready.',
      ui: 'home/dashboards',
      cli: 'dashboards repo share',
    })
    .input(HomeDashboardInput)
    .mutation(({ ctx, input }) => ctx.core.homeDashboards.share(input)),
  resolve: procedure
    .meta({
      tier: 'confirm',
      title: 'Settle a Home dashboard conflict',
      description:
        'Keeps your change on top of the default branch (an open PR gets a merge that keeps your file) or drops it for the branch’s version.',
      ui: 'home/dashboards',
      cli: 'dashboards repo resolve',
    })
    .input(ResolveHomeChangeInput)
    .mutation(({ ctx, input }) => ctx.core.homeDashboards.resolve(input)),
});
