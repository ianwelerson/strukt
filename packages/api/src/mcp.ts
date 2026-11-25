import {
  AddServerInput,
  CallApiInput,
  DiscoverInput,
  ImportPickInput,
  ConfirmMappingInput,
  DismissInput,
  RegistrySearchInput,
  ProposeInput,
  SetCategoryInput,
  PreviewServerInput,
  ServerIdInput,
  SiteIconInput,
  RemoveServerInput,
  ProjectServersInput,
  ProjectRecommendationsInput,
  SetForProjectInput,
  ConfirmRepoServerInput,
  SetEnabledInput,
  SetSecretInput,
  AddSecretInput,
  FinishSignInInput,
  LookupInput,
  EnvLookupInput,
  UseEnvSecretInput,
  UpdateServerInput,
  type McpHost,
} from '@strukt/provider-mcp';
import { StruktError } from '@strukt/shared';
import { basename } from 'node:path';
import { procedure, router, type ApiContext } from './trpc';

const hostOf = (ctx: ApiContext): McpHost => {
  if (!ctx.mcp)
    throw new StruktError('UNAVAILABLE', 'MCP servers are set up by the engine, and there is none here.');
  return ctx.mcp;
};

/**
 * MCP servers: add after you confirm the exact command, status, tools and what agents get.
 *
 * Tiers (ADR 0027): a chat proposes setup with cards and only you confirm. Adding a server, its
 * secrets and signing in are `never`: the chat's Add server and key cards open the shared
 * flows, so a secret is only ever typed there. Mapping a tracker is `never` too, as its card
 * runs it. Checking a server, turning it on or off and setting a category ask first.
 */
export const mcpRouter = router({
  list: procedure
    .meta({
      tier: 'read',
      title: 'List MCP servers',
      description: 'Lists the MCP servers you added with their status, category and tools.',
      ui: 'settings/connections',
      cli: 'mcp list',
    })
    .query(({ ctx }) => (ctx.mcp ? ctx.mcp.list() : [])),
  importScan: procedure
    .meta({
      tier: 'read',
      title: 'Find MCP servers in other apps',
      description:
        "Lists MCP servers set up in other apps' config files on this Mac, with their exact commands. Runs nothing.",
      ui: 'setup/mcp',
      cli: 'mcp import-scan',
    })
    .query(({ ctx }) => hostOf(ctx).importScan()),
  importFound: procedure
    .meta({
      tier: 'confirm',
      title: 'Bring in MCP servers from other apps',
      description: "Adds the MCP servers you picked from other apps' configs. Secrets go to the Keychain.",
      ui: 'setup/mcp',
      cli: 'mcp import',
    })
    .input(ImportPickInput)
    .mutation(({ ctx, input }) => hostOf(ctx).importFound(input)),
  preview: procedure
    .meta({
      tier: 'read',
      title: 'Preview an MCP server',
      description:
        'Shows who publishes a server, the exact command or URL and the variables it would run with, without running it.',
      ui: 'settings/connections',
      cli: 'mcp preview',
    })
    .input(PreviewServerInput)
    .query(({ ctx, input }) => hostOf(ctx).preview(input)),
  add: procedure
    .meta({
      tier: 'never',
      title: 'Add an MCP server',
      description:
        'Saves a server you confirmed, puts its secrets in the Keychain, then starts it once to list its tools.',
      ui: 'settings/connections',
      cli: 'mcp add',
    })
    .input(AddServerInput)
    .mutation(({ ctx, input }) => hostOf(ctx).add(input)),
  update: procedure
    .meta({
      tier: 'never',
      title: 'Change an MCP server',
      description:
        "Changes a server's name, command or address, variables and headers after you saw what it will run, saves new secret values to the Keychain and checks it again. A project server's entry in .strukt/mcp.json changes too.",
      ui: 'project/connections',
      cli: 'mcp update',
    })
    .input(UpdateServerInput)
    .mutation(({ ctx, input }) => hostOf(ctx).update(input)),
  config: procedure
    .meta({
      tier: 'read',
      title: "An MCP server's config",
      description:
        "A server's command or address, variables and headers, with secrets only named. For its edit form.",
      ui: 'project/connections',
      cli: 'mcp config',
    })
    .input(ServerIdInput)
    .query(({ ctx, input }) => {
      const config = hostOf(ctx).configOf(input.id);
      if (!config) throw new StruktError('NOT_FOUND', `There is no MCP server called ${input.id}.`);
      return config;
    }),
  envLookup: procedure
    .meta({
      tier: 'read',
      title: "Find an MCP server's key in the project env",
      description:
        "Looks for the variables a server needs in the project's env files, across the whole repo. Says which files it read and where each variable is set. Never returns a value.",
      ui: 'project/connections',
      cli: 'mcp env-lookup',
    })
    .input(EnvLookupInput)
    .query(({ ctx, input }) => hostOf(ctx).envLookup(input)),
  useEnvSecret: procedure
    .meta({
      tier: 'never',
      title: 'Use a key from the project env for an MCP server',
      description:
        "Copies one variable from a project's env file into the Keychain for a server, after you confirmed it, and checks the server again. The file is read once, now.",
      ui: 'project/connections',
      cli: 'mcp use-env-secret',
    })
    .input(UseEnvSecretInput)
    .mutation(({ ctx, input }) => hostOf(ctx).useEnvSecret(input)),
  cancelSignIn: procedure
    .meta({
      tier: 'confirm',
      title: 'Stop an MCP sign-in',
      description: 'Stops a sign-in that waits for the browser. The sign-in ends at once.',
      ui: 'project/connections',
      cli: 'mcp cancel-sign-in',
    })
    .input(ServerIdInput)
    .mutation(({ ctx, input }) => hostOf(ctx).cancelSignIn(input)),
  remove: procedure
    .meta({
      tier: 'never',
      title: 'Remove an MCP server',
      description: 'Stops using a server and removes its secrets from the Keychain.',
      ui: 'settings/connections',
      cli: 'mcp remove',
    })
    .input(RemoveServerInput)
    .mutation(({ ctx, input }) => hostOf(ctx).remove(input)),
  forProject: procedure
    .meta({
      tier: 'read',
      title: "List a project's MCP servers",
      description:
        "Lists the servers a project can use (from the app, the project and its whole repo) and the repo's servers waiting for you.",
      ui: 'project/connections',
      cli: 'mcp project',
    })
    .input(ProjectServersInput)
    .query(({ ctx, input }) => (ctx.mcp ? ctx.mcp.forProject(input) : { servers: [], pending: [] })),
  projectRecommendations: procedure
    .meta({
      tier: 'read',
      title: 'Recommend MCP servers for a project',
      description:
        'Lists services a project uses, from its app folder and the repo root, that a server could connect.',
      ui: 'project/connections',
      cli: 'mcp project-recommendations',
    })
    .input(ProjectRecommendationsInput)
    .query(({ ctx, input }) => (ctx.mcp ? ctx.mcp.projectRecommendations(input) : [])),
  suggestions: procedure
    .meta({
      tier: 'read',
      title: 'Recommend MCP servers for every project',
      description:
        'Lists, per project, services it uses that a server could connect, with the ones you said are not for it.',
      ui: 'mcp',
      cli: 'mcp suggestions',
    })
    .query(({ ctx }) => (ctx.mcp ? ctx.mcp.suggestions() : [])),
  confirmFromRepo: procedure
    .meta({
      tier: 'never',
      title: "Confirm a server from the repo's config",
      description:
        "Confirms a server from the repo's .strukt/mcp.json on this Mac after you saw its exact command, then starts it once to list its tools.",
      ui: 'project/connections',
      cli: 'mcp confirm-from-repo',
    })
    .input(ConfirmRepoServerInput)
    .mutation(({ ctx, input }) => hostOf(ctx).confirmFromRepo(input)),
  setForProject: procedure
    .meta({
      tier: 'confirm',
      title: 'Turn an MCP server off for a project',
      description: 'Turns a server off or on for one project only.',
      ui: 'project/connections',
      cli: 'mcp set-for-project',
    })
    .input(SetForProjectInput)
    .mutation(({ ctx, input }) => hostOf(ctx).setForProject(input)),
  resources: procedure
    .meta({
      tier: 'read',
      title: 'List an MCP server’s resources',
      description: 'Lists a server’s resources and resource templates, as last listed.',
      ui: 'project/connections',
      cli: 'mcp resources',
    })
    .input(ServerIdInput)
    .query(({ ctx, input }) => hostOf(ctx).resources(input)),
  signIn: procedure
    .meta({
      tier: 'never',
      title: 'Sign in to an MCP server',
      description: 'Opens the server’s sign-in page in your browser. Tokens go to the Keychain.',
      ui: 'project/connections',
      cli: 'mcp sign-in',
    })
    .input(ServerIdInput)
    .mutation(({ ctx, input }) => hostOf(ctx).signIn(input)),
  signInLink: procedure
    .meta({
      tier: 'read',
      title: 'Sign-in link of an MCP server',
      description:
        'The sign-in page of a sign-in that waits for the browser, to open by hand when the browser didn’t open. Nothing when no sign-in waits.',
      ui: 'project/connections',
      cli: 'mcp sign-in-link',
    })
    .input(ServerIdInput)
    .query(({ ctx, input }) => hostOf(ctx).signInLink(input)),
  finishSignIn: procedure
    .meta({
      tier: 'never',
      title: 'Finish an MCP sign-in by hand',
      description:
        'Finishes a waiting sign-in with the address the browser ended on, for a browser that couldn’t come back to Strukt by itself.',
      ui: 'project/connections',
      cli: 'mcp finish-sign-in',
    })
    .input(FinishSignInInput)
    .mutation(({ ctx, input }) => hostOf(ctx).finishSignIn(input)),
  setEnabled: procedure
    .meta({
      tier: 'confirm',
      title: 'Turn an MCP server on or off',
      description: 'Turns a server on or off for everything.',
      ui: 'settings/connections',
      cli: 'mcp set-enabled',
    })
    .input(SetEnabledInput)
    .mutation(({ ctx, input }) => hostOf(ctx).setEnabled(input)),
  setSecret: procedure
    .meta({
      tier: 'never',
      title: 'Change an MCP server secret',
      description: 'Saves a new value for one of a server’s secrets in the Keychain and checks it again.',
      ui: 'settings/connections',
      cli: 'mcp set-secret',
    })
    .input(SetSecretInput)
    .mutation(({ ctx, input }) => hostOf(ctx).setSecret(input)),
  addSecret: procedure
    .meta({
      tier: 'never',
      title: 'Add a secret to an MCP server',
      description:
        'Adds a token header (Authorization, with Bearer) or a secret variable to a server, saves its value in the Keychain and checks it again. For a server whose sign-in through the browser can’t work.',
      ui: 'settings/connections',
      cli: 'mcp add-secret',
    })
    .input(AddSecretInput)
    .mutation(({ ctx, input }) => hostOf(ctx).addSecret(input)),
  check: procedure
    .meta({
      tier: 'confirm',
      title: 'Check an MCP server',
      description: 'Starts or reaches a server you added and lists its tools again.',
      ui: 'settings/connections',
      cli: 'mcp check',
    })
    .input(ServerIdInput)
    .mutation(({ ctx, input }) => hostOf(ctx).check(input)),
  tools: procedure
    .meta({
      tier: 'read',
      title: 'List an MCP server’s tools',
      description: 'Lists a server’s tools with their arguments, as last listed.',
      ui: 'settings/connections',
      cli: 'mcp tools',
    })
    .input(ServerIdInput)
    .query(({ ctx, input }) => hostOf(ctx).tools(input)),
  profile: procedure
    .meta({
      tier: 'read',
      title: 'Show what an MCP server gives you',
      description:
        "Reads a server's tools and resources as last listed and says what it gives you: its category, what it only reads, what changes things and asks first, what a dashboard can read and how it signs in. Calls nothing on the server.",
      ui: 'settings/connections',
      cli: 'mcp profile',
    })
    .input(ServerIdInput)
    .query(({ ctx, input }) => hostOf(ctx).profile(input)),
  discover: procedure
    .meta({
      tier: 'read',
      title: 'Sample an API source',
      description:
        "Calls an API source's GET once and says where its rows are, each field's path and type, a few rows, and why there is nothing to chart when there isn't. Saves nothing. Its sign-in is never in the answer.",
      ui: 'settings/connections',
      cli: 'mcp discover',
    })
    .input(DiscoverInput)
    .query(({ ctx, input }) => hostOf(ctx).discover(input)),
  callApi: procedure
    .meta({
      // A chat's confirmation card runs it after you allowed the exact call. Never a tool of its
      // own: agents call API sources through their own tools, which ask first when not a GET.
      tier: 'never',
      title: 'Call an API source',
      description:
        "Calls an API source once with plain query values and gives back its answer. A project's source only answers in that project. Its sign-in is never in the answer.",
      ui: 'settings/connections',
      cli: 'mcp call-api',
    })
    .input(CallApiInput)
    .mutation(async ({ ctx, input }) => {
      const result = await hostOf(ctx).callApiSource(input.id, { query: input.query ?? {} }, input.projectId);
      return { text: result.text };
    }),
  icon: procedure
    .meta({
      // Image data for the window; nothing Home needs.
      tier: 'never',
      title: 'Get an MCP server’s icon',
      description:
        'Gives the favicon of the server’s website as a data URL, fetched only when online and cached for a week.',
      ui: 'settings/connections',
      cli: 'mcp icon',
    })
    .input(ServerIdInput)
    .query(({ ctx, input }) => (ctx.mcp ? ctx.mcp.icon(input.id) : { id: input.id, icon: null })),
  siteIcon: procedure
    .meta({
      // Image data for the window; nothing Home needs.
      tier: 'never',
      title: 'Get a service’s icon',
      description:
        'Gives the favicon of a service you haven’t connected, from its website, remote address or npm or PyPI package, as a data URL. Fetched only when online and cached for a week.',
      ui: 'settings/connections',
      cli: 'mcp site-icon',
    })
    .input(SiteIconInput)
    .query(({ ctx, input }) => (ctx.mcp ? ctx.mcp.siteIcon(input.site) : { site: input.site, icon: null })),
  propose: procedure
    .meta({
      tier: 'confirm',
      title: 'Propose an MCP mapping',
      description:
        'Proposes how a category’s actions map onto a server’s tools, from their names and then the small model.',
      ui: 'settings/connections',
      cli: 'mcp propose',
    })
    .input(ProposeInput)
    .mutation(({ ctx, input }) => hostOf(ctx).propose(input)),
  autoMap: procedure
    .meta({
      // A chat proposes it with a Map as a tracker card (propose_setup), never as a tool.
      tier: 'never',
      title: 'Map a tracker MCP server',
      description:
        'Maps a tracker server’s tools the way connecting does. Applied when every action is found, else kept for you to confirm. Its issues then show in Work.',
      ui: 'settings/connections',
      cli: 'mcp auto-map',
    })
    .input(ServerIdInput)
    .mutation(({ ctx, input }) => hostOf(ctx).autoMap(input)),
  confirmMapping: procedure
    .meta({
      tier: 'confirm',
      title: 'Use an MCP mapping',
      description: 'Saves the mapping you confirmed. A tracker’s items then show in Work.',
      ui: 'settings/connections',
      cli: 'mcp confirm-mapping',
    })
    .input(ConfirmMappingInput)
    .mutation(({ ctx, input }) => hostOf(ctx).confirmMapping(input)),
  setCategory: procedure
    .meta({
      tier: 'confirm',
      title: 'Set an MCP server’s category',
      description: 'Sets a server’s category without a mapping.',
      ui: 'settings/connections',
      cli: 'mcp set-category',
    })
    .input(SetCategoryInput)
    .mutation(({ ctx, input }) => hostOf(ctx).setCategory(input)),
  search: procedure
    .meta({
      tier: 'read',
      title: 'Search the MCP Registry',
      description: 'Searches the official MCP Registry and shows how each server would run.',
      ui: 'settings/connections',
      cli: 'mcp search',
    })
    .input(RegistrySearchInput)
    .query(({ ctx, input }) => hostOf(ctx).search(input)),
  recommendations: procedure
    .meta({
      tier: 'read',
      title: 'Recommend MCP servers',
      description: 'Lists services your repos use that an MCP server could connect, from their files.',
      ui: 'settings/connections',
      cli: 'mcp recommendations',
    })
    .query(({ ctx }) => {
      if (!ctx.mcp) return [];
      const roots = new Map<string, string>();
      for (const p of ctx.core.projects.list()) roots.set(p.repoPath, basename(p.repoPath));
      return ctx.mcp.recommendations([...roots].map(([root, name]) => ({ root, name })));
    }),
  lookupOfficial: procedure
    .meta({
      tier: 'confirm',
      title: 'Look up a service’s official MCP server',
      description:
        'Reads the service’s own docs with a small AI call (it uses your tokens) and checks what it finds: the address is on the service’s domain, or the package’s repo is the service’s.',
      ui: 'settings/connections',
      cli: 'mcp lookup-official',
    })
    .input(LookupInput)
    .mutation(({ ctx, input }) => hostOf(ctx).lookupOfficial(input)),
  officialLookups: procedure
    .meta({
      tier: 'read',
      title: 'List official MCP server lookups',
      description: 'What earlier lookups found on each service’s website.',
      ui: 'settings/connections',
      cli: 'mcp official-lookups',
    })
    .query(({ ctx }) => (ctx.mcp ? ctx.mcp.officialLookups() : [])),
  dismiss: procedure
    .meta({
      tier: 'confirm',
      title: 'Dismiss an MCP recommendation',
      description: 'Hides a recommendation so it doesn’t come back, or shows it again.',
      ui: 'settings/connections',
      cli: 'mcp dismiss',
    })
    .input(DismissInput)
    .mutation(({ ctx, input }) => hostOf(ctx).dismiss(input)),
});
