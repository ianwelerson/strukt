import {
  DashboardChatInput,
  ChatModelInput,
  ChatProviderInput,
  ExploreServerInput,
  HomeActionIdInput,
  HomeConfirmInput,
  HomeNewChapterInput,
  HomeSendInput,
  HomeTimelineInput,
  MemoryAddInput,
  MemoryIdInput,
  MemoryUpdateInput,
  type HomeService,
} from '@strukt/home';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';
import { procedure, router, type ApiContext } from './trpc';

const homeOf = (ctx: ApiContext): HomeService => {
  if (!ctx.home) throw new StruktError('UNAVAILABLE', 'Home runs in the engine, and there is none here.');
  return ctx.home;
};

/**
 * Home (D12): the chat, its cards, chapters and memory. Only you send, confirm and decline;
 * Home itself gets the reads (what needs you, the overview, its memory) as tools.
 */
export const homeRouter = router({
  timeline: procedure
    .meta({
      tier: 'never',
      title: 'Show the Home chat',
      description:
        "Shows Home's conversation in the open chapter (or one you pick), its cards and what it is doing now.",
      ui: 'home',
      cli: 'home timeline',
    })
    .input(HomeTimelineInput)
    .query(({ ctx, input }) => homeOf(ctx).timeline(input)),
  send: procedure
    .meta({
      tier: 'never',
      title: 'Message Home',
      description: 'Sends a message to Home with a snapshot of your projects and spaces.',
      ui: 'home',
      cli: 'home send',
    })
    .input(HomeSendInput)
    .mutation(({ ctx, input }) => homeOf(ctx).send(input)),
  stop: procedure
    .meta({
      tier: 'never',
      title: 'Stop Home',
      description: 'Ends the answer Home is writing. What it said so far is kept.',
      ui: 'home',
      cli: 'home stop',
    })
    .mutation(({ ctx }) => homeOf(ctx).stop()),
  confirm: procedure
    .meta({
      tier: 'never',
      title: 'Confirm a Home card',
      description:
        'Runs what a Home card asked for, or creates the space on a Ready to create card, with your edits.',
      ui: 'home',
      cli: 'home confirm',
    })
    .input(HomeConfirmInput)
    .mutation(({ ctx, input }) => homeOf(ctx).confirm(input)),
  decline: procedure
    .meta({
      tier: 'never',
      title: 'Decline a Home card',
      description: 'Closes a Home card without running anything. Home hears that you declined.',
      ui: 'home',
      cli: 'home decline',
    })
    .input(HomeActionIdInput)
    .mutation(({ ctx, input }) => homeOf(ctx).decline(input)),
  dashboard: procedure
    .meta({
      tier: 'never',
      title: 'Build an app dashboard with AI',
      description:
        "Starts a dashboard conversation in Home for a dashboard that spans projects, or about one of Home's dashboards. It samples only read-only tools and saves nothing until you confirm its card.",
      ui: 'home/dashboards',
      cli: 'home dashboard',
    })
    .input(DashboardChatInput)
    .mutation(({ ctx, input }) => homeOf(ctx).dashboard(input)),
  needsYou: procedure
    .meta({
      tier: 'read',
      title: 'What needs you',
      description:
        'Lists everything waiting on you: open Inbox cards, PRs waiting for your review and new Work items.',
      ui: 'home/overview',
      cli: 'home needs-you',
    })
    .query(({ ctx }) => homeOf(ctx).needsYou()),
  overview: procedure
    .meta({
      tier: 'read',
      title: 'Show the overview',
      description: 'Shows what needs you, every open space, Up next, memory and slots in one view.',
      ui: 'home/overview',
      cli: 'home overview',
    })
    .query(({ ctx }) => homeOf(ctx).overview()),
  draftHandover: procedure
    .meta({
      tier: 'never',
      title: 'Draft a Home handover',
      description: "Has the small model write a handover from Home's open chapter, for you to edit.",
      ui: 'home/new-chapter',
      cli: 'home draft-handover',
    })
    .mutation(({ ctx }) => homeOf(ctx).chapters.draftHandover()),
  models: procedure
    .meta({
      tier: 'read',
      title: "Home's model",
      description: 'Shows the AI provider, model and effort Home runs on, and the ones it could.',
      ui: 'home',
      cli: 'home models',
    })
    .query(({ ctx }) => homeOf(ctx).modelChoice()),
  setModel: procedure
    .meta({
      tier: 'never',
      title: "Change Home's model",
      description:
        "Switches the model and effort of Home's open chapter. New chapters start on the settings' default.",
      ui: 'home',
      cli: 'home set-model',
    })
    .input(ChatModelInput)
    .mutation(({ ctx, input }) => homeOf(ctx).setModel(input)),
  setProvider: procedure
    .meta({
      tier: 'never',
      title: "Change Home's AI provider",
      description:
        'Switches the AI provider Home runs on. A chapter that has talked gives way to a new one that carries its last messages.',
      ui: 'home',
      cli: 'home set-provider',
    })
    .input(ChatProviderInput)
    .mutation(({ ctx, input }) => homeOf(ctx).setProvider(input)),
  newChapter: procedure
    .meta({
      tier: 'never',
      title: 'Start a new Home chapter',
      description:
        'Closes the open Home chapter and starts a fresh session from the handover. The old one is kept.',
      ui: 'home/new-chapter',
      cli: 'home new-chapter',
    })
    .input(HomeNewChapterInput)
    .mutation(({ ctx, input }) => homeOf(ctx).chapters.start(input)),
  memory: procedure
    .meta({
      tier: 'read',
      title: 'Show Home memory',
      description: 'Lists what Home remembers about you, your projects and your rules.',
      ui: 'home/memory',
      cli: 'home memory',
    })
    .query(({ ctx }) => homeOf(ctx).memory.list()),
  remember: procedure
    .meta({
      tier: 'never',
      title: 'Add to Home memory',
      description: 'Adds something Home keeps across every chapter: about you, a project, or a rule.',
      ui: 'home/memory',
      cli: 'home remember',
    })
    .input(MemoryAddInput)
    .mutation(({ ctx, input }) => homeOf(ctx).memory.add(input)),
  editMemory: procedure
    .meta({
      tier: 'never',
      title: 'Edit Home memory',
      description: 'Changes the words or the group of one thing Home remembers.',
      ui: 'home/memory',
      cli: 'home edit-memory',
    })
    .input(MemoryUpdateInput)
    .mutation(({ ctx, input }) => homeOf(ctx).memory.update(input)),
  forget: procedure
    .meta({
      tier: 'never',
      title: 'Remove from Home memory',
      description: 'Removes one thing Home remembers. Its next answer no longer knows it.',
      ui: 'home/memory',
      cli: 'home forget',
    })
    .input(MemoryIdInput)
    .mutation(({ ctx, input }) => homeOf(ctx).memory.remove(input)),
  brief: procedure
    .meta({
      tier: 'never',
      title: 'Write the morning brief now',
      description: 'Writes the morning brief into the Home chat now instead of at its set time.',
      ui: 'home',
      cli: 'home brief',
    })
    .mutation(({ ctx }) => homeOf(ctx).morningBrief(true)),
  digest: procedure
    .meta({
      tier: 'never',
      title: 'Write a digest now',
      description: 'Batches what happened since the last digest into one Home message now.',
      ui: 'home',
      cli: 'home digest',
    })
    .mutation(({ ctx }) => homeOf(ctx).digest(true)),
});

/** A project's chat: Home's parts scoped to one project (D18.4). */
const chatOf = (ctx: ApiContext, projectId: string) => homeOf(ctx).project(projectId);
const ProjectId = z.object({ projectId: z.string().min(1) });

/**
 * The project chat on a project's page: the same cards and chapters as Home, its own session
 * per project. Only you send, confirm and decline; its tools are Home's.
 */
export const projectChatRouter = router({
  timeline: procedure
    .meta({
      tier: 'never',
      title: "Show a project's chat",
      description: "Shows a project chat's conversation in the open chapter (or one you pick) and its cards.",
      ui: 'project/chat',
      cli: 'project-chat timeline',
    })
    .input(
      ProjectId.extend({
        chapterId: z.string().min(1).optional(),
        after: z.number().int().min(0).optional(),
      }).strict(),
    )
    .query(({ ctx, input }) => {
      const { projectId, ...rest } = input;
      return chatOf(ctx, projectId).timeline(rest);
    }),
  send: procedure
    .meta({
      tier: 'never',
      title: "Message a project's chat",
      description: "Sends a message to a project's chat with a snapshot of that project.",
      ui: 'project/chat',
      cli: 'project-chat send',
    })
    .input(HomeSendInput.extend(ProjectId.shape).strict())
    .mutation(({ ctx, input }) => chatOf(ctx, input.projectId).send({ text: input.text })),
  explore: procedure
    .meta({
      tier: 'never',
      title: 'Explore an MCP server',
      description:
        "Asks a project's chat to read an MCP server's tools and say what could be watched, calling none of them.",
      ui: 'project/connections',
      cli: 'project-chat explore',
    })
    .input(ExploreServerInput.extend(ProjectId.shape).strict())
    .mutation(({ ctx, input }) => chatOf(ctx, input.projectId).explore({ server: input.server })),
  dashboard: procedure
    .meta({
      tier: 'never',
      title: 'Build a dashboard with AI',
      description:
        "Starts a dashboard conversation in a project's chat, from one MCP server or about one dashboard. It samples only read-only tools and saves nothing until you confirm its card.",
      ui: 'project/dashboards',
      cli: 'project-chat dashboard',
    })
    .input(DashboardChatInput.unwrap().extend(ProjectId.shape).strict())
    .mutation(({ ctx, input }) => {
      const { projectId, ...rest } = input;
      return chatOf(ctx, projectId).dashboard(rest);
    }),
  stop: procedure
    .meta({
      tier: 'never',
      title: "Stop a project's chat",
      description: "Ends the answer a project's chat is writing. What it said so far is kept.",
      ui: 'project/chat',
      cli: 'project-chat stop',
    })
    .input(ProjectId.strict())
    .mutation(({ ctx, input }) => chatOf(ctx, input.projectId).stop()),
  confirm: procedure
    .meta({
      tier: 'never',
      title: "Confirm a project chat's card",
      description:
        "Runs what a project chat's card asked for, or creates the space on a Ready to create card, with your edits.",
      ui: 'project/chat',
      cli: 'project-chat confirm',
    })
    .input(ProjectId.extend(HomeConfirmInput.shape).strict())
    .mutation(({ ctx, input }) => {
      const { projectId, ...rest } = input;
      return chatOf(ctx, projectId).confirm(rest);
    }),
  decline: procedure
    .meta({
      tier: 'never',
      title: "Decline a project chat's card",
      description: "Closes a project chat's card without running anything. The chat hears that you declined.",
      ui: 'project/chat',
      cli: 'project-chat decline',
    })
    .input(HomeActionIdInput.extend(ProjectId.shape).strict())
    .mutation(({ ctx, input }) => chatOf(ctx, input.projectId).decline({ actionId: input.actionId })),
  models: procedure
    .meta({
      tier: 'read',
      title: "A project chat's model",
      description: "Shows the AI provider, model and effort a project's chat runs on, and the ones it could.",
      ui: 'project/chat',
      cli: 'project-chat models',
    })
    .input(ProjectId.strict())
    .query(({ ctx, input }) => chatOf(ctx, input.projectId).modelChoice()),
  setModel: procedure
    .meta({
      tier: 'never',
      title: "Change a project chat's model",
      description:
        "Switches the model and effort of a project chat's open chapter. Dashboard building starts on a model picked for it.",
      ui: 'project/chat',
      cli: 'project-chat set-model',
    })
    .input(ChatModelInput.extend(ProjectId.shape).strict())
    .mutation(({ ctx, input }) => {
      const { projectId, ...rest } = input;
      return chatOf(ctx, projectId).setModel(rest);
    }),
  setProvider: procedure
    .meta({
      tier: 'never',
      title: "Change a project chat's AI provider",
      description:
        "Switches the AI provider of a project's chat. A chapter that has talked gives way to a new one that carries its last messages.",
      ui: 'project/chat',
      cli: 'project-chat set-provider',
    })
    .input(ChatProviderInput.extend(ProjectId.shape).strict())
    .mutation(({ ctx, input }) => chatOf(ctx, input.projectId).setProvider({ provider: input.provider })),
  newChapter: procedure
    .meta({
      tier: 'never',
      title: "Start a new chapter in a project's chat",
      description:
        "Closes the open chapter of a project's chat and starts a fresh session from a handover. The old one is kept.",
      ui: 'project/chat',
      cli: 'project-chat new-chapter',
    })
    .input(
      ProjectId.extend({
        title: z.string().trim().max(120).optional(),
        handover: z.string().trim().min(1).max(40_000).optional(),
        carryTodos: z.boolean().default(true),
        carryLastMessages: z.boolean().default(false),
      }).strict(),
    )
    .mutation(({ ctx, input }) => {
      const { projectId, ...rest } = input;
      return chatOf(ctx, projectId).chapters.start(rest);
    }),
});

/**
 * The dashboard builder's chat: one per dashboard, and one for a new dashboard, in a project or
 * in Home's app dashboards when there is no project.
 */
const builderOf = (
  ctx: ApiContext,
  input: { projectId?: string | undefined; dashboardId?: string | undefined },
) => homeOf(ctx).builder(input.projectId ?? null, input.dashboardId ?? null);
const BuilderScope = z.object({
  projectId: z.string().min(1).optional(),
  /** The dashboard whose chat this is; left out, the chat for a new dashboard. */
  dashboardId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,47}$/)
    .optional(),
});

/**
 * The dashboard builder (D18.7): a panel inside the Dashboards tab with its own conversation
 * about one dashboard, so it works while the project chat is busy. Each dashboard keeps its chat
 * until you clear it. Without a projectId it builds Home's app dashboards. Only you start, send,
 * confirm, decline and clear.
 */
export const dashboardChatRouter = router({
  timeline: procedure
    .meta({
      tier: 'never',
      title: 'Show the dashboard builder',
      description: "Shows the dashboard builder's conversation, its cards and what it is doing now.",
      ui: 'project/dashboards',
      cli: 'dashboard-chat timeline',
    })
    .input(BuilderScope.extend({ after: z.number().int().min(0).optional() }).strict())
    .query(({ ctx, input }) =>
      builderOf(ctx, input).timeline(input.after !== undefined ? { after: input.after } : {}),
    ),
  start: procedure
    .meta({
      tier: 'never',
      title: 'Start the dashboard builder',
      description:
        "Starts the builder on a new dashboard, one from an MCP server, or a change to one. A dashboard's chat goes on from where it was. It samples only read-only tools and saves nothing until you confirm its card.",
      ui: 'project/dashboards',
      cli: 'dashboard-chat start',
    })
    .input(DashboardChatInput.unwrap().extend(BuilderScope.shape).strict())
    .mutation(({ ctx, input }) => {
      const { projectId: _projectId, ...rest } = input;
      return builderOf(ctx, input).dashboard(rest);
    }),
  send: procedure
    .meta({
      tier: 'never',
      title: 'Message the dashboard builder',
      description: 'Sends a message to the dashboard builder.',
      ui: 'project/dashboards',
      cli: 'dashboard-chat send',
    })
    .input(HomeSendInput.extend(BuilderScope.shape).strict())
    .mutation(({ ctx, input }) => builderOf(ctx, input).send({ text: input.text })),
  stop: procedure
    .meta({
      tier: 'never',
      title: 'Stop the dashboard builder',
      description: 'Ends the answer the dashboard builder is writing.',
      ui: 'project/dashboards',
      cli: 'dashboard-chat stop',
    })
    .input(BuilderScope.strict())
    .mutation(({ ctx, input }) => builderOf(ctx, input).stop()),
  clear: procedure
    .meta({
      tier: 'never',
      title: "Clear a dashboard builder's chat",
      description:
        "Stops the builder's answer and forgets its conversation and cards, so the next start begins a new chat. The dashboard stays as it is.",
      ui: 'project/dashboards',
      cli: 'dashboard-chat clear',
    })
    .input(BuilderScope.strict())
    .mutation(({ ctx, input }) => builderOf(ctx, input).clear()),
  confirm: procedure
    .meta({
      tier: 'never',
      title: "Confirm a dashboard builder's card",
      description:
        'Runs what a builder card asked for: adds a server, saves a secret to the Keychain, sends your pick, or builds the dashboard.',
      ui: 'project/dashboards',
      cli: 'dashboard-chat confirm',
    })
    .input(BuilderScope.extend(HomeConfirmInput.shape).strict())
    .mutation(({ ctx, input }) => {
      const { projectId: _projectId, dashboardId: _dashboardId, ...rest } = input;
      return builderOf(ctx, input).confirm(rest);
    }),
  decline: procedure
    .meta({
      tier: 'never',
      title: "Decline a dashboard builder's card",
      description: 'Closes a builder card without running anything. The builder hears that you declined.',
      ui: 'project/dashboards',
      cli: 'dashboard-chat decline',
    })
    .input(HomeActionIdInput.extend(BuilderScope.shape).strict())
    .mutation(({ ctx, input }) => builderOf(ctx, input).decline({ actionId: input.actionId })),
  models: procedure
    .meta({
      tier: 'read',
      title: "The dashboard builder's model",
      description:
        'Shows the AI provider, model and effort the dashboard builder runs on, and the ones it could.',
      ui: 'project/dashboards',
      cli: 'dashboard-chat models',
    })
    .input(BuilderScope.strict())
    .query(({ ctx, input }) => builderOf(ctx, input).modelChoice()),
  setModel: procedure
    .meta({
      tier: 'never',
      title: "Change the dashboard builder's model",
      description: 'Switches the model and effort the dashboard builder runs on.',
      ui: 'project/dashboards',
      cli: 'dashboard-chat set-model',
    })
    .input(ChatModelInput.extend(BuilderScope.shape).strict())
    .mutation(({ ctx, input }) => {
      const { projectId: _projectId, dashboardId: _dashboardId, ...rest } = input;
      return builderOf(ctx, input).setModel(rest);
    }),
  setProvider: procedure
    .meta({
      tier: 'never',
      title: "Change the dashboard builder's AI provider",
      description: 'Switches the AI provider the dashboard builder runs on.',
      ui: 'project/dashboards',
      cli: 'dashboard-chat set-provider',
    })
    .input(ChatProviderInput.extend(BuilderScope.shape).strict())
    .mutation(({ ctx, input }) => builderOf(ctx, input).setProvider({ provider: input.provider })),
});
