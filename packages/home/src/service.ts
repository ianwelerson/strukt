/**
 * Home (D12): one long-running session of the default AI provider with no file tools, whose
 * only tools are Strukt's own (made from the router). Every message carries a snapshot of
 * your projects and spaces; anything that changes something waits for your confirmation.
 */
import {
  completeTracked,
  HOME_SCOPE,
  isLostSession,
  SESSION_LOST_NOTE,
  SUBAGENT_TOOLS,
  subagentCap,
  type Core,
} from '@strukt/core';
import type { Database, HomeActionRow, HomeChapterRow, HomeMessageRow, Json } from '@strukt/db';
import {
  costOf,
  EFFORTS,
  type AgentEvent,
  type AgentProvider,
  type AgentSession,
  type Effort,
  type HostTool,
  type McpServerSpec,
  type ModelInfo,
  type ToolPermit,
} from '@strukt/providers';
import {
  experienceInstructions,
  abortable,
  CallStoppedError,
  deadline,
  experimentalLabel,
  AUTONOMY_LEVELS,
  isCallStopped,
  serverState,
  keyNameFor,
  StruktError,
  pickerNote,
  whyNotIn,
  withCallSignal,
  type FeatureId,
  type McpStateInput,
} from '@strukt/shared';
import { mkdirSync } from 'node:fs';
import { z } from 'zod';
import { digestSince, todayAt } from './digest';
import { spacesToday } from './today';
import { DASHBOARD_SUGGESTION_RULES } from './dashboardRules';
import {
  APP_DASHBOARD_INSTRUCTIONS,
  HANDOVER_SYSTEM,
  HOME_INSTRUCTIONS,
  memoryBlock,
  BUILDER_INSTRUCTIONS,
  projectInstructions,
  SERVER_SETUP_RULES,
  SETUP_CARD_RULES,
} from './instructions';
import {
  buildSnapshot,
  needsYou,
  projectLabel,
  type NeedsYou,
  type ProjectScope,
  type Vitals,
} from './snapshot';
import { createSetupCards, ProposeSetupArgs } from './setup';
import { mentionedTicket, relatedSpaces, resolveProject, titleFrom } from './start';
import { createHomeStore, dayOf, type HomeStore } from './store';
import { PUSH_PATHS, routerTools, toolText, type CallProcedure, type RouterProcedure } from './tools';

export const HomeSendInput = z.object({ text: z.string().trim().min(1).max(20_000) }).strict();
/** "Explore this server" (D18.4): the project chat reads an MCP server's tools and asks. */
export const ExploreServerInput = z.object({ server: z.string().trim().min(1).max(200) }).strict();
/** "Build with AI" (D18.7): the project chat builds a dashboard, from a server or changing one. */
export const DashboardChatInput = z
  .object({
    server: z.string().trim().min(1).max(200).optional(),
    dashboardId: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,47}$/)
      .optional(),
  })
  .strict()
  .default({});
export const HomeTimelineInput = z
  .object({ chapterId: z.string().min(1).optional(), after: z.number().int().min(0).optional() })
  .default({});
export const HomeActionIdInput = z.object({ actionId: z.string().min(1) }).strict();
export const HomeConfirmInput = z
  .object({
    actionId: z.string().min(1),
    /** For a Ready to create card: start now, set up and wait, or add it to the queue. */
    start: z.enum(['start', 'set_up_and_wait', 'queue']).default('start'),
    /** Your changes to the card before confirming it. */
    edits: z
      .object({
        title: z.string().trim().min(1).max(200).optional(),
        projectId: z.string().min(1).optional(),
        /** The space to stack on, or null for none. */
        stackedOn: z.string().min(1).nullable().optional(),
        brief: z.string().trim().min(1).max(100_000).optional(),
        /** The approval level the space starts with (ADR 0058). */
        autonomy: z.enum(AUTONOMY_LEVELS).optional(),
      })
      .strict()
      .optional(),
    /**
     * For an Add server or a secret card: the values you typed. They go straight to the
     * Keychain and are never kept with the card, its result or the chat.
     */
    secrets: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), z.string().min(1).max(4000)).optional(),
    /**
     * For a key card: use the variable from this env file of the project, one the card offered.
     * The engine copies it to the Keychain. The value never passes through the window.
     */
    fromEnv: z
      .object({
        projectId: z.string().min(1).max(64),
        path: z.string().min(1).max(500),
        variable: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/),
      })
      .strict()
      .optional(),
    /** For an options card: the ids you picked. */
    choice: z.array(z.string().min(1).max(64)).min(1).max(8).optional(),
    /** For a Link a tracker card: the tracker and team you picked (the card's own otherwise). */
    link: z
      .object({ tracker: z.string().min(1).max(100), team: z.string().min(1).max(200).nullable() })
      .strict()
      .optional(),
    /** For a model card: the model and effort you picked (the card's own otherwise). */
    model: z
      .object({ model: z.string().trim().min(1).max(200), effort: z.enum(EFFORTS).nullable() })
      .strict()
      .optional(),
    /**
     * The card opened a shared flow (Add an MCP server, Create ticket) and you confirmed it there,
     * so it ran already: what it made. The card records it and never runs anything again.
     */
    /** For an approval card: allow this tool for good in this chat's scope (R3-99c). */
    always: z.boolean().optional(),
    done: z
      .object({
        serverId: z.string().min(1).max(100).optional(),
        ticket: z
          .object({ key: z.string().min(1).max(100), url: z.string().max(2000) })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
/** Switches this chat's model and effort, for the open chapter. */
export const ChatModelInput = z
  .object({ model: z.string().trim().min(1).max(200), effort: z.enum(EFFORTS).optional() })
  .strict();
/** Switches this chat's AI provider. */
export const ChatProviderInput = z.object({ provider: z.string().trim().min(1).max(100) }).strict();

/**
 * Chats started for one kind of work run on a model picked for it, not the settings' default.
 * Building dashboards reads tool lists and writes a spec: a fast model does it well.
 */
export const TASK_MODELS = {
  dashboard: { model: 'claude-sonnet-5-5', effort: 'medium' },
} as const satisfies Record<string, { model: string; effort: Effort }>;

export const HomeNewChapterInput = z
  .object({
    title: z.string().trim().max(120).optional(),
    /** The handover you reviewed. Drafted for you when left out. */
    handover: z.string().trim().min(1).max(40_000).optional(),
    carryTodos: z.boolean().default(true),
    carryLastMessages: z.boolean().default(false),
  })
  .strict()
  .default({ carryTodos: true, carryLastMessages: false });
export const MemoryAddInput = z
  .object({
    group: z.enum(['you', 'projects', 'rules']),
    text: z.string().trim().min(1).max(2000),
    projectId: z.string().min(1).nullable().optional(),
  })
  .strict();
export const MemoryUpdateInput = z
  .object({
    memoryId: z.string().min(1),
    text: z.string().trim().min(1).max(2000).optional(),
    group: z.enum(['you', 'projects', 'rules']).optional(),
  })
  .strict();
export const MemoryIdInput = z.object({ memoryId: z.string().min(1) }).strict();

const StartWorkArgs = z.object({
  request: z.string().min(1).max(20_000).describe("The user's own words asking for the work."),
  title: z.string().max(120).optional().describe('A short name for the space.'),
  project: z.string().max(200).optional().describe('The project the user named, or its id.'),
  ticket: z.string().max(60).optional().describe('A ticket key, only when the user mentioned one.'),
  brief: z.array(z.string().min(1).max(2000)).min(1).max(8).describe('Two to five bullets for the space.'),
  skills: z.array(z.string().min(1).max(100)).max(10).optional().describe('Skills that fit the work.'),
});
const AskSpaceArgs = z.object({
  spaceId: z.string().min(1).describe("The space's id from the snapshot."),
  question: z.string().min(1).max(4000),
});
const RememberArgs = z.object({
  group: z.enum(['you', 'projects', 'rules']),
  text: z.string().min(1).max(500).describe('One sentence, as the user would put it.'),
  projectId: z.string().optional(),
});

const ProposeServerArgs = z.object({
  server: z
    .string()
    .min(1)
    .max(100)
    .describe(
      "The server's id or name, as a dashboard or the repo's .strukt/mcp.json names it, or the service.",
    ),
  why: z.string().max(300).optional().describe('One sentence on what the user gets from it.'),
});
const AskSecretArgs = z.object({
  server: z.string().min(1).max(100).describe("The added server's id."),
  name: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/)
    .optional()
    .describe(
      "The variable or header the server needs, like RESEND_API_KEY or Authorization, when it doesn't name a secret yet.",
    ),
});
const OfferChoicesArgs = z.object({
  question: z.string().min(1).max(200).describe('A short question.'),
  style: z
    .enum(['cards', 'chips'])
    .describe(
      'cards: dashboards to pick, each with what it shows and the tools it reads. chips: short answers.',
    ),
  options: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        title: z.string().min(1).max(80),
        detail: z.string().max(240).optional().describe('What it shows.'),
        why: z
          .string()
          .max(200)
          .optional()
          .describe('Cards: one line on why it is worth watching, from the sampled data.'),
        widgets: z
          .array(z.string().max(40))
          .max(8)
          .optional()
          .describe('Cards: the widgets it uses (stat, line, bar, table…).'),
        fields: z
          .array(z.string().max(120))
          .max(12)
          .optional()
          .describe('Cards: the fields of the sampled rows it charts, as paths.'),
        tools: z.array(z.string().max(100)).max(8).optional().describe('server/tool it reads.'),
      }),
    )
    .min(2)
    .max(6),
  multiple: z.boolean().optional().describe('The user may pick more than one.'),
});

/** A name as it may appear inside a guide tag. */
const clean = (name: string) => name.replace(/[^\w .:-]/g, '');

/** How the next message is opened: what the model sees before your words. */
export const snapshotBlock = (snapshot: string) => `<snapshot>\n${snapshot}\n</snapshot>\n\n`;

/** How many past messages "carry the last messages" brings into a new chapter. */
const CARRIED_MESSAGES = 5;
/** ask_space waits this long for the read-only copy to answer. */
const ASK_TIMEOUT_MS = 120_000;
/** A tool's answer is kept this long in the timeline. */
const TOOL_OUTPUT_KEPT = 4000;

/**
 * Stop asks the agent to stop and waits this long for it to confirm. Past it the turn ends at
 * once anyway and the session is closed (the next message resumes it), so Stop never hangs.
 */
export const STOP_GRACE_MS = 1500;
/** A turn with no word from the agent for this long has lost its stream: it ends with an error. */
export const TURN_STALL_MS = 10 * 60_000;
/**
 * After the connection dropped or the Mac slept during a turn: back online, the agent has this
 * long to carry on; still offline, the turn ends after `OFFLINE_TURN_MS`.
 */
export const RECONNECT_GRACE_MS = 60_000;
export const OFFLINE_TURN_MS = 2 * 60_000;
/** Reading the context's size after a turn waits this long at most. */
const CONTEXT_READ_MS = 5_000;

/** Why a turn ended without its result: you stopped it, or its stream died. */
class TurnLost extends Error {
  constructor(readonly why: 'stalled' | 'dropped') {
    super(why);
  }
}

/** The words for a turn whose stream died, with what to do. */
const LOST_TURN = {
  stalled: 'The answer stopped coming: no word from the AI for 10 minutes. Send your message again to retry.',
  dropped:
    'The connection dropped during this answer and it didn’t pick up again. Send your message again to retry.',
} as const;

/** Text with every secret you typed taken out, for errors that echo their input. */
export function redact(text: string, secrets: Record<string, string> | undefined): string {
  let out = text;
  for (const value of Object.values(secrets ?? {}))
    if (value.trim().length >= 4) out = out.split(value.trim()).join('••••');
  return out;
}

export interface HomeDeps {
  database: Database;
  core: Core;
  /** The router's procedures, from `@strukt/api`. */
  procedures: () => readonly RouterProcedure[];
  /** Runs a procedure as a window would. */
  call: CallProcedure;
  /** The folder Home's session runs in. It reads and writes nothing there. */
  cwd: string;
  vitals?: () => Vitals | null;
  now?: () => number;
  onError?: (error: unknown, context: string) => void;
  /** Wait between checks while ask_space waits for an answer (tests pass a small one). */
  askPollMs?: number;
  /** MCP servers a project can use, for a project chat's snapshot. */
  servers?: (projectId: string) => { id: string; name: string; status: string }[];
  /**
   * The MCP servers a chat's session gets: for a project chat, the ones that reach its project
   * (D18.2); for Home (no project), the app-wide ones only. A project's servers never reach
   * Home's session: app dashboards read them through the router's tools and that project.
   */
  mcpServers?: (projectId?: string) => Readonly<Record<string, McpServerSpec>>;
  /** What the chat's MCP servers offer, from their profiles: reads, and changes that ask first. */
  mcpInstructions?: (projectId?: string) => string;
  /**
   * More tools Strukt runs for the chat (the daemon's API sources), with the same reach as
   * `mcpServers`. `confirm` shows a confirmation card that runs `path` with `input` once you
   * confirm it.
   */
  extraTools?: (
    projectId: string | undefined,
    confirm: ConfirmCall,
    /** The chat's requirement: code mode's calls go through it, and wait on its approval cards. */
    requirement: ToolPermit,
  ) => HostTool[];
  /**
   * The full names of the chat's MCP tools by what they may do (the servers' profile marks):
   * `reads` run at once, `asks` wait for an approval card in the chat. Any other MCP tool is
   * refused, so a project's server never runs in Home.
   */
  mcpTools?: (projectId?: string) => { reads: readonly string[]; asks: readonly string[] };
}

/** Shows a confirmation card that runs one router procedure after you confirm it. */
export type ConfirmCall = (card: {
  path: string;
  title: string;
  description: string;
  input: Record<string, Json>;
}) => { actionId: string };

/** One chat built from Home's parts: Home itself, or a project's chat when `projectId` is set. */
interface ChatDeps extends HomeDeps {
  projectId?: string;
  /**
   * The dashboard builder: a chat of its own, scoped to building one dashboard (D18.7). It keeps
   * its own chapters and session, so it works while the project chat is busy.
   */
  builder?: boolean;
  /** The builder's dashboard: one chat per dashboard, and one (null) for a new dashboard. */
  dashboardId?: string | null;
}

/**
 * Where a dashboard builder's chat is kept: one per dashboard and one for a new dashboard, in
 * each project and in Home. It lasts across closing the panel and restarts until you clear it.
 */
export const builderScope = (projectId: string | null, dashboardId: string | null) =>
  `dashboards:${projectId ?? ''}#${dashboardId ?? 'new'}`;

export interface HomeTimeline {
  on: boolean;
  chapter: HomeChapterRow | null;
  chapters: Pick<
    HomeChapterRow,
    'id' | 'seq' | 'title' | 'status' | 'turns' | 'day' | 'startedAt' | 'endedAt'
  >[];
  messages: HomeMessageRow[];
  actions: HomeActionRow[];
  /** Spaces the messages mention, for rows and live tiles. */
  spaces: {
    id: string;
    title: string;
    status: string;
    phase: string | null;
    projectId: string;
    branch: string;
  }[];
  running: boolean;
  /** Text streaming in for the running turn. */
  streaming: string;
  context: { used: number; window: number; percent: number };
  /** The context is past your threshold: offer a new chapter. */
  suggestChapter: boolean;
}

function createChat(deps: ChatDeps) {
  const { core } = deps;
  const now = deps.now ?? Date.now;
  /** The project whose chat this is; null for Home. */
  const projectId = deps.projectId ?? null;
  const builder = deps.builder === true;
  /** The dashboard this builder chat belongs to; null for a new one. */
  const boundDashboard = builder ? (deps.dashboardId ?? null) : null;
  // The builder's chapters and cards live apart from the project chat's (and Home's).
  const store: HomeStore = createHomeStore(
    deps.database,
    now,
    builder ? builderScope(projectId, boundDashboard) : (projectId ?? ''),
  );
  const onError = deps.onError ?? (() => {});
  // A project's chat follows the project's own values (its model, effort, provider) over the app's.
  const settings = () => core.settings.get(projectId ? { projectId } : {});
  const features = (id: FeatureId) => Boolean((settings() as Record<string, unknown>)[`features.${id}`]);
  // A project's chat belongs to its page and works whether Home is on or not.
  const on = () => (projectId || builder ? true : features('home'));

  let live: {
    session: AgentSession;
    events: AsyncIterator<AgentEvent>;
    chapterId: string;
    provider: AgentProvider;
    model: string;
    memoryVersion: number;
    /** The MCP servers it started with: a server added, removed or changed starts it again. */
    servers: string;
    /** It resumed a saved session the agent hasn't confirmed yet. */
    resumed: boolean;
  } | null = null;
  let running: Promise<void> | null = null;
  /** A turn is being set up (between a send or a start and its turn running). */
  let claimed = false;
  /**
   * The running turn's controls: `tools` cuts the calls its tools make (Stop does that first, so
   * the agent can confirm at once), `turn` ends the turn itself without waiting for the agent.
   */
  let turnControl: { tools: AbortController; turn: AbortController } | null = null;
  let streaming = '';
  let memoryVersion = 0;
  // Digests start from now: history before Home first ran isn't news.
  let digestCursor = Number(
    store.lastOfKind('digest')?.data.untilSeq ?? store.lastOfKind('brief')?.data.untilSeq ?? NaN,
  );
  if (!Number.isFinite(digestCursor)) digestCursor = core.events.lastSeq();

  function assertOn() {
    if (!on())
      throw new StruktError('CONFLICT', 'Home is turned off. Turn it on in Settings, under Features.');
  }

  function openChapter(): HomeChapterRow {
    return store.openChapter() ?? store.createChapter({});
  }

  const pendingCards = () => store.actions('pending').map((a) => ({ actionId: a.id, title: a.title }));

  const need = (): NeedsYou => needsYou({ core, features }, pendingCards());

  // Tools ----------------------------------------------------------------------------------

  async function requestConfirmation(
    procedure: RouterProcedure & { meta: { title: string; description: string; card?: string } },
    input: Record<string, unknown>,
  ) {
    // Some cards show what would happen (a dashboard plan, a widget diff). That check runs
    // first; when it fails, the agent hears why and no card is shown.
    const preview = procedure.meta.card ? await deps.call(procedure.meta.card, input) : undefined;
    const chapter = openChapter();
    const action = store.createAction({
      chapterId: chapter.id,
      kind: 'call',
      path: procedure.path,
      title: procedure.meta.title,
      input: input as Record<string, Json>,
      found: {
        description: procedure.meta.description,
        ...(preview !== undefined ? { preview: preview as Json } : {}),
      },
    });
    store.append(chapter.id, 'action', procedure.meta.title, { actionId: action.id });
    return { actionId: action.id };
  }

  async function startWork(raw: Record<string, unknown>) {
    const args = StartWorkArgs.parse(raw);
    // A project's chat starts work in its project unless you named another.
    if (projectId && !args.project) args.project = projectId;
    const projects = core.projects.list();
    if (!projects.length)
      return { text: 'There are no projects yet. Ask the user to add a repo first.', isError: true };
    const text = `${args.request}\n${args.title ?? ''}`;
    const resolved = resolveProject(text, projects, args.project);
    if (resolved.kind === 'ambiguous')
      return {
        text: `More than one project fits: ${resolved.candidates.map((p) => `${projectLabel(p)} [${p.id}]`).join(', ')}. Ask the user which one, then call start_work again with its id.`,
        isError: true,
      };
    if (resolved.kind === 'none')
      return {
        text: `No project matches. The projects are: ${resolved.projects.map((p) => `${projectLabel(p)} [${p.id}]`).join(', ')}. Ask the user which one.`,
        isError: true,
      };
    const project = resolved.project;
    // A ticket only when you mentioned one: most work has none.
    const key = args.ticket ?? mentionedTicket(args.request);
    let ticket: { provider: string; key: string; title: string; workItemId: string } | null = null;
    let ticketNote: string;
    if (key) {
      const card = features('work')
        ? core.work.board({}).cards.find((c) => c.key?.toUpperCase() === key.toUpperCase())
        : undefined;
      if (card?.provider && card.key && card.workItemId) {
        ticket = { provider: card.provider, key: card.key, title: card.title, workItemId: card.workItemId };
        ticketNote = `${card.key} ${card.title}`;
      } else
        ticketNote = `${key} was not found in your trackers. It starts without a ticket, and you can link one later.`;
    } else ticketNote = 'None. You can link one later.';
    const brief = args.brief.map((b) => `- ${b.trim()}`).join('\n');
    const spaces = core.spaces.list({});
    const related = relatedSpaces(`${args.request}\n${brief}`, project, spaces, (id) =>
      core.ai.store.aiWrittenFiles(id),
    );
    const stack = related[0];
    const title = args.title?.trim() || titleFrom(args.request);
    const workflow = settings()['workflow.default'];
    const v = deps.vitals?.();
    const chapter = openChapter();
    const input: Record<string, Json> = {
      projectId: project.id,
      title,
      brief,
      ...(ticket ? { ticket: ticket.key } : {}),
      ...(stack ? { stackedOn: stack.space.id } : {}),
    };
    const found: Record<string, Json> = {
      request: args.request,
      project: { id: project.id, name: project.name, label: projectLabel(project), appPath: project.appPath },
      alternatives: resolved.alternatives.map((p) => ({ id: p.id, label: projectLabel(p) })),
      ticket: ticket ? { key: ticket.key, title: ticket.title, provider: ticket.provider } : null,
      ticketNote,
      related: related.slice(0, 3).map((r) => ({
        spaceId: r.space.id,
        title: r.space.title,
        branch: r.space.branch,
        reason: r.reason,
        files: r.files,
      })),
      stackedOn: stack
        ? { spaceId: stack.space.id, branch: stack.space.branch, title: stack.space.title }
        : null,
      skills: args.skills ?? [],
      workflow: typeof workflow === 'string' ? workflow : null,
      // The level the space starts with unless you pick another on the card (ADR 0058).
      autonomy: core.settings.get({ projectId: project.id })['spaces.autonomy'],
      memoryFree: v?.memory?.freePct ?? null,
      memoryLevel: v?.memory?.level ?? null,
    };
    const action = store.createAction({ chapterId: chapter.id, kind: 'create_space', title, input, found });
    store.append(chapter.id, 'action', `Ready to create "${title}"`, { actionId: action.id });
    return {
      text: [
        `Showed a Ready to create card (${action.id}). Nothing is created until the user confirms it.`,
        `Project: ${projectLabel(project)}.`,
        `Ticket: ${ticketNote}`,
        stack
          ? `Related: ${stack.reason} The new space is based on its branch ${stack.space.branch} so they don't conflict.`
          : 'Related: no open space touches the same thing.',
        'Tell the user in one or two sentences what you found; the card shows the rest.',
      ].join('\n'),
    };
  }

  async function askSpace(raw: Record<string, unknown>) {
    const { spaceId, question } = AskSpaceArgs.parse(raw);
    const space = core.spaces.get(spaceId);
    const open = core.ai.store.openChapter(space.id);
    if (!open?.agentSessionId)
      return { text: `"${space.title}" has no conversation yet, so there is nothing to ask.` };
    const ask = core.ai.chapters.ask({ chapterId: open.id, question });
    const until = now() + ASK_TIMEOUT_MS;
    const poll = deps.askPollMs ?? 500;
    for (;;) {
      const found = core.ai.chapters.asks({ chapterId: open.id }).find((a) => a.id === ask.id);
      if (found && found.status !== 'running')
        return found.status === 'done'
          ? { text: found.answer || '(no answer)' }
          : { text: found.error ?? 'The question failed.', isError: true };
      if (now() > until) return { text: 'No answer within two minutes. Try again later.', isError: true };
      await new Promise((r) => setTimeout(r, poll));
    }
  }

  function remember(raw: Record<string, unknown>) {
    const args = RememberArgs.parse(raw);
    const projectId =
      args.projectId && core.projects.list().some((p) => p.id === args.projectId) ? args.projectId : null;
    const row = store.addMemory({ group: args.group, text: args.text.trim(), projectId, source: 'home' });
    memoryVersion++;
    return { text: `Remembered (${row.id}). The user sees it in the Memory panel and can edit it.` };
  }

  // Servers and their setup (cards, never instructions) --------------------------------

  interface ServerList {
    servers: (McpStateInput & { confirmedAt?: number; scope?: string })[];
    pending: {
      key: string;
      displayName: string;
      reason: 'new' | 'changed';
      hash: string;
      secrets: string[];
      oauth: boolean;
      preview: Record<string, unknown>;
    }[];
  }
  async function serverList(): Promise<ServerList> {
    if (projectId) {
      const r = (await deps.call('mcp.forProject', { projectId })) as ServerList;
      return { servers: r.servers, pending: r.pending ?? [] };
    }
    const all = (await deps.call('mcp.list', undefined)) as ServerList['servers'];
    return { servers: all.filter((x) => (x.scope ?? 'app') === 'app'), pending: [] };
  }
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const projectName = () => (projectId ? projectLabel(core.projects.summary(projectId)) : undefined);
  const stateCtx = () => {
    const name = projectName();
    return name ? { projectName: name } : {};
  };
  const stateText = (st: ReturnType<typeof serverState>) =>
    `${st.displayName}: ${st.label}${st.reason ? `. ${st.reason}` : ''}${st.fixLabel ? ` Fix: ${st.fixLabel}.` : ''}`;

  async function serverStates() {
    const { servers, pending } = await serverList();
    const lines = servers.map((x) => stateText(serverState(x, stateCtx())));
    for (const p of pending.filter((x) => x.reason === 'new'))
      lines.push(`${p.displayName} (${p.key}): in the repo's .strukt/mcp.json, not added on this Mac yet.`);
    return {
      text: lines.length
        ? `${lines.join('\n')}\nFor a server that isn't ready or isn't added, call propose_server. For a missing key, call ask_secret.`
        : 'No MCP servers yet. Call propose_server with the service the user wants.',
    };
  }

  function card(
    kind: 'add_server' | 'server_secret' | 'choose' | 'setup',
    title: string,
    found: Record<string, Json>,
  ) {
    const chapter = openChapter();
    const action = store.createAction({ chapterId: chapter.id, kind, title, input: {}, found });
    store.append(chapter.id, 'action', title, { actionId: action.id });
    return action;
  }

  async function proposeServer(raw: Record<string, unknown>) {
    const { server, why } = ProposeServerArgs.parse(raw);
    const { servers, pending } = await serverList();
    const added = servers.find((x) => same(x.id, server) || same(x.displayName, server));
    if (added) {
      const st = serverState(added, stateCtx());
      if (st.ready) return { text: `${added.displayName} is added and connected. Go on.` };
      const action = card('add_server', `Set up ${added.displayName}`, {
        mode: 'state',
        serverId: added.id,
        displayName: added.displayName,
        ...(why ? { why } : {}),
      });
      return {
        text: `Showed a card (${action.id}) with ${stateText(st)} Its button runs the fix. Say in one sentence what it needs. Give no manual steps.`,
      };
    }
    const repo = pending.find((p) => same(p.key, server) || same(p.displayName, server));
    if (repo) {
      const action = card('add_server', `Add ${repo.displayName}`, {
        mode: 'repo',
        key: repo.key,
        hash: repo.hash,
        displayName: repo.displayName,
        secrets: repo.secrets,
        oauth: repo.oauth,
        preview: repo.preview as Json,
        ...(why ? { why } : {}),
      });
      return {
        text: `Showed an Add server card (${action.id}) for ${repo.displayName} from the repo's .strukt/mcp.json. Nothing runs until the user clicks Add server. Say in one sentence why it's needed. Give no manual steps.`,
      };
    }
    const found = (await deps.call('mcp.search', { query: server, limit: 10 })) as {
      servers: {
        name: string;
        title: string;
        description: string;
        installs: {
          config: Record<string, unknown>;
          inputs: { name: string; description: string; secret: boolean }[];
        }[];
      }[];
    };
    const runnable = found.servers.filter((x) => x.installs[0]);
    const q = server.toLowerCase();
    const best =
      runnable.find((x) => `${x.name} ${x.title}`.toLowerCase().includes(q)) ?? runnable[0] ?? null;
    if (!best)
      return {
        text: `No server for ${server} in the repo or the MCP Registry runs from Strukt. Tell the user in one sentence that they can add one by hand on the Connections tab. Give no manual install steps.`,
        isError: true,
      };
    const install = best.installs[0]!;
    const displayName = best.title || best.name;
    const preview = (await deps.call('mcp.preview', {
      displayName,
      source: 'registry',
      registryName: best.name,
      config: install.config,
    })) as Record<string, unknown>;
    const secretInputs = install.inputs.filter((i) => i.secret);
    const action = card('add_server', `Add ${displayName}`, {
      mode: 'registry',
      displayName,
      registryName: best.name,
      description: best.description.slice(0, 400),
      config: install.config as Json,
      preview: preview as Json,
      secrets: secretInputs.map((i) => i.name),
      // What each value is, so Add an MCP server opens with the registry's fields. Never values.
      inputs: install.inputs.map((i) => ({
        name: i.name,
        description: i.description,
        secret: i.secret,
        required: Boolean((i as { required?: boolean }).required),
        default: i.secret ? null : ((i as { default?: string | null }).default ?? null),
      })),
      notes: Object.fromEntries(
        secretInputs.filter((i) => i.description).map((i) => [i.name, i.description]),
      ),
      ...(why ? { why } : {}),
    });
    return {
      text: `Showed an Add server card (${action.id}) for ${displayName} from the MCP Registry, with the exact command it runs. Nothing runs until the user clicks Add server. Say in one sentence why it's needed. Give no manual steps.`,
    };
  }

  async function askSecret(raw: Record<string, unknown>) {
    const { server, name } = AskSecretArgs.parse(raw);
    const { servers } = await serverList();
    const s = servers.find((x) => same(x.id, server) || same(x.displayName, server));
    if (!s) return { text: `${server} isn't added yet. Call propose_server first.`, isError: true };
    const declared = (s.env ?? []).filter((e) => e.secret).map((e) => e.name);
    const st = serverState(s, stateCtx());
    const remote = s.transport === 'http' || s.transport === 'sse';
    // A server that names no secret still takes one (UF-009): Strukt adds it, by the name given.
    let names = declared;
    let add = false;
    if (name && !declared.some((d) => same(d, name))) {
      names = [remote && !/^[A-Za-z0-9-]+$/.test(name) ? 'Authorization' : name];
      add = true;
    } else if (st.fix?.kind === 'secret' && st.fix.add) {
      names = st.fix.names.length ? st.fix.names : [keyNameFor(s.displayName)];
      add = true;
    } else if (!names.length) {
      names = [remote ? 'Authorization' : keyNameFor(s.displayName)];
      add = true;
    }
    const renew = st.fix?.kind === 'secret' && st.fix.renew;
    // Where the project's env files set it, across the whole repo (UF-007). Paths, never values.
    let fromEnv: { projectId: string; project: string; path: string; variable: string }[] = [];
    let looked: { project: string; files: string[] }[] = [];
    try {
      const lookup = (await deps.call('mcp.envLookup', {
        id: s.id,
        ...(projectId ? { projectId } : {}),
        ...(remote && names[0] === 'Authorization' ? {} : { names }),
      })) as {
        projects: {
          projectId: string;
          name: string;
          looked: string[];
          found: { name: string; path: string; empty: boolean }[];
        }[];
      };
      fromEnv = lookup.projects
        .flatMap((p) =>
          p.found
            .filter((f) => !f.empty)
            .map((f) => ({ projectId: p.projectId, project: p.name, path: f.path, variable: f.name })),
        )
        .slice(0, 5);
      looked = lookup.projects.map((p) => ({ project: p.name, files: p.looked.slice(0, 20) }));
    } catch {
      // No project or no engine lookup: the field alone.
    }
    const action = card('server_secret', `${s.displayName} needs its key`, {
      serverId: s.id,
      displayName: s.displayName,
      names,
      ...(add ? { add: true } : {}),
      ...(renew ? { renew: true } : {}),
      ...(st.reason && !st.ready ? { reason: st.reason } : {}),
      fromEnv: fromEnv as unknown as Json,
      looked: looked as unknown as Json,
    });
    const files = looked.reduce((n, l) => n + l.files.length, 0);
    const envNote = fromEnv.length
      ? ` It also offers to use ${fromEnv[0]!.variable} from ${fromEnv[0]!.path}, copied to the Keychain only if the user confirms.`
      : ` ${names.join(', ')} isn't set in the project's env files (looked in ${files} file${files === 1 ? '' : 's'}).`;
    return {
      text: `Showed a card (${action.id}) with a secure field for ${names.join(', ')}${renew ? ' (Update key)' : ''}, saved to the Keychain.${envNote} The key never goes in the chat. Say in one sentence what the card does. Give no other steps.`,
    };
  }

  function offerChoices(raw: Record<string, unknown>) {
    const args = OfferChoicesArgs.parse(raw);
    // A dashboard card names what it shows, why, its widgets, the fields it charts and the call
    // it reads. One that leaves any out goes back to the agent, and no card shows.
    if (args.style === 'cards') {
      const missing = args.options.flatMap((o) =>
        (
          [
            ['detail', o.detail],
            ['why', o.why],
            ['widgets', o.widgets?.length],
            ['fields', o.fields?.length],
            ['tools', o.tools?.length],
          ] as const
        )
          .filter(([, v]) => !v)
          .map(([k]) => `options.${o.id}: add ${k}`),
      );
      if (missing.length)
        return {
          text: `The options can't be shown:\n${missing.map((m) => `- ${m}`).join('\n')}\nEach card needs what it shows (detail), one line on why (why), its widgets, the sampled fields it charts and the server/tool it reads. Nothing was shown to the user.`,
          isError: true,
        };
    }
    // One set of options waits at a time. The same options again (a retried call) show nothing
    // new. Other options take the place of the ones still waiting.
    const chapterId = openChapter().id;
    const waiting = store.actions('pending').filter((a) => a.kind === 'choose' && a.chapterId === chapterId);
    const ids = (o: unknown) =>
      ((o as { id: string }[] | undefined) ?? [])
        .map((x) => x.id)
        .sort()
        .join('\n');
    const same = waiting.find(
      (a) =>
        a.found?.question === args.question &&
        ids(a.found?.options) === ids(args.options) &&
        a.found?.style === args.style,
    );
    if (same)
      return {
        text: `These options are showing already (${same.id}). The user's pick comes as their next message. Write nothing more now.`,
      };
    for (const a of waiting)
      store.updateAction(a.id, { status: 'declined', decidedAt: now(), result: { replaced: true } });
    const action = card('choose', args.question, {
      question: args.question,
      style: args.style,
      multiple: Boolean(args.multiple),
      options: args.options.map((o) => ({
        id: o.id,
        title: o.title,
        ...(o.detail ? { detail: o.detail } : {}),
        ...(o.why ? { why: o.why } : {}),
        ...(o.widgets?.length ? { widgets: o.widgets } : {}),
        ...(o.fields?.length ? { fields: o.fields } : {}),
        ...(o.tools?.length ? { tools: o.tools } : {}),
      })),
    });
    return {
      text: `Showed the options (${action.id}). The user's pick comes as their next message. Write nothing more now.`,
    };
  }

  const own = (
    name: string,
    description: string,
    input: z.ZodObject,
    readOnly: boolean,
    run: (
      args: Record<string, unknown>,
    ) => Promise<{ text: string; isError?: boolean }> | { text: string; isError?: boolean },
  ): HostTool => ({
    name,
    description,
    input,
    readOnly,
    async run(args) {
      try {
        return await run(args);
      } catch (error) {
        return {
          text:
            error instanceof z.ZodError
              ? error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
              : error instanceof Error
                ? error.message
                : String(error),
          isError: true,
        };
      }
    },
  });

  /** Approval cards the session is waiting on, by action id. */
  const approvals = new Map<string, (allow: boolean) => void>();

  /**
   * The chat's tool requirement. Strukt's own tools run (they only make cards when they'd change
   * anything). An MCP tool marked read-only runs; one that changes things, or isn't marked,
   * waits for an approval card in the chat; any other is refused.
   */
  /** Sub-agents running in this chat now, by the call that started each. */
  const helpers = new Set<string>();

  function sessionPermit(): ToolPermit {
    const split = (tool: string) => {
      const [, server = '', ...rest] = tool.split('__');
      return { server, name: rest.join('__') };
    };
    return {
      check(call) {
        if (call.tool.startsWith('mcp__strukt__')) return { decision: 'allow' };
        // Sub-agents: up to the Settings cap in this chat, and what memory allows.
        if (SUBAGENT_TOOLS.has(call.tool)) {
          const s = settings();
          const no =
            subagentCap(s['ai.subAgents'], helpers.size) ?? core.ai.runtime.subagentLimit(helpers.size);
          if (no) return { decision: 'deny', reason: no };
          helpers.add(call.id);
          return { decision: 'allow' };
        }
        const tiers = deps.mcpTools?.(projectId ?? undefined) ?? { reads: [], asks: [] };
        if (tiers.reads.includes(call.tool)) return { decision: 'allow' };
        const { server, name } = split(call.tool);
        if (tiers.asks.includes(call.tool)) {
          // You allowed this tool for good in this chat's scope (R3-99c).
          if (deps.core.alwaysAllow.list({ projectId: projectId ?? HOME_SCOPE }).includes(call.tool))
            return { decision: 'allow' };
          return {
            decision: 'ask',
            reason: `${name} from ${server} can change things there.`,
            alwaysAllow: call.tool,
          };
        }
        return {
          decision: 'deny',
          reason: call.tool.startsWith('mcp__')
            ? `${name} from ${server} isn't one of this chat's tools.`
            : `${call.tool} isn't one of this chat's tools.`,
        };
      },
      async approve(call, reason, signal) {
        const { server, name } = split(call.tool);
        const chapter = openChapter();
        const title = `Use ${name} from ${server}?`;
        const action = store.createAction({
          chapterId: chapter.id,
          kind: 'approval',
          title,
          input: call.input as Record<string, Json>,
          found: { description: `${reason} Nothing runs until you confirm.`, tool: call.tool },
        });
        store.append(chapter.id, 'action', title, { actionId: action.id });
        const allow = await new Promise<boolean>((resolve) => {
          approvals.set(action.id, resolve);
          signal?.addEventListener(
            'abort',
            () => {
              if (approvals.get(action.id) !== resolve) return;
              approvals.delete(action.id);
              if (store.action(action.id).status === 'pending')
                store.updateAction(action.id, { status: 'failed', error: 'The chat stopped waiting.' });
              resolve(false);
            },
            { once: true },
          );
        });
        return allow ? { allow: true } : { allow: false, message: 'The user declined it. It did not run.' };
      },
      ask: async () => null,
    };
  }

  /** A card that runs one procedure after you confirm it, from a tool that isn't the router's. */
  const confirmCall: ConfirmCall = ({ path, title, description, input }) => {
    const chapter = openChapter();
    const action = store.createAction({
      chapterId: chapter.id,
      kind: 'call',
      path,
      title,
      input,
      found: { description },
    });
    store.append(chapter.id, 'action', title, { actionId: action.id });
    return { actionId: action.id };
  };

  /**
   * A push or PR for a space whose project has no checks is the user's: Home's tool is refused
   * with the reason, and the space gets a Ready to push card.
   */
  function pushRefusal(path: string, input: unknown): string | null {
    if (!PUSH_PATHS.has(path)) return null;
    const spaceId = (input as { spaceId?: unknown } | undefined)?.spaceId;
    if (typeof spaceId !== 'string') return null;
    try {
      return deps.core.prs.agentRefusal(spaceId);
    } catch {
      // An unknown space: the call itself says so once confirmed.
      return null;
    }
  }

  /**
   * Everything Home's session may call: the router's tools and Home's own. Each runs with the
   * running turn's signal, so Stop cuts the calls it makes (an MCP sample, a check) at once.
   */
  function tools(): HostTool[] {
    return allTools().map((t) => ({
      ...t,
      run: (args: Record<string, unknown>) => withCallSignal(turnControl?.tools.signal, () => t.run(args)),
    }));
  }

  function allTools(): HostTool[] {
    return [
      ...routerTools(deps.procedures(), {
        call: deps.call,
        confirm: requestConfirmation,
        features,
        refuse: pushRefusal,
      }),
      ...(deps.extraTools?.(projectId ?? undefined, confirmCall, sessionPermit()) ?? []),
      own(
        'start_work',
        'Proposes a new space for work the user asked for: finds the project, a ticket only if they mentioned one, and open spaces touching the same thing to stack on. Shows a Ready to create card; creates nothing until the user confirms.',
        StartWorkArgs,
        false,
        startWork,
      ),
      own(
        'ask_space',
        "Asks a read-only copy of a space's AI session a question. The space's own session is not touched.",
        AskSpaceArgs,
        true,
        askSpace,
      ),
      own(
        'server_states',
        "Every MCP server this chat can use, each with its state, the reason when it isn't ready and its fix, and the repo's servers not added yet. Read before proposing a dashboard.",
        z.object({}),
        true,
        serverStates,
      ),
      own(
        'propose_server',
        "Shows a card to add an MCP server the user needs (from the repo's .strukt/mcp.json or the MCP Registry) with an Add server button that runs Strukt's add flow after the user confirms. For a server that is added but not ready, the card shows its fix (install uv, sign in, check again). Use it instead of giving install steps.",
        ProposeServerArgs,
        false,
        proposeServer,
      ),
      own(
        'ask_secret',
        "Shows a card with a field for an added server's secret (an API key, a token), saved to the Keychain for that server only. Use it instead of telling the user to set environment variables.",
        AskSecretArgs,
        false,
        askSecret,
      ),
      own(
        'offer_choices',
        'Shows options to pick: dashboards as cards (title, what it shows, why, its widgets, the sampled fields it charts and the tools it reads), or a short question with answer chips. The pick comes back as the next message.',
        OfferChoicesArgs,
        false,
        offerChoices,
      ),
      own(
        'propose_setup',
        "Shows a setup card instead of steps: link a tracker and its team to a project, switch this chat's model and effort, map a tracker MCP server so its issues show in Work, or open Create ticket prefilled from the conversation. Each runs only after the user confirms it.",
        ProposeSetupArgs,
        false,
        (args) => setup.propose(args),
      ),
      own(
        'remember',
        'Keeps a lasting preference, project fact or rule in Home memory. The user can edit or remove it.',
        RememberArgs,
        false,
        remember,
      ),
    ];
  }

  // The session ------------------------------------------------------------------------------

  /**
   * The model and effort a new chat chapter starts on: the model in Settings when you picked one,
   * else automatic choice's chat route when it is on (ADR 0039), else the provider's default.
   */
  async function modelFor(
    provider: AgentProvider,
  ): Promise<{ model: string; effort: Effort | 'default'; models: ModelInfo[] }> {
    const models = await core.ai.runtime.modelsOf(provider);
    const s = settings();
    const wanted = models.find((m) => m.id === s['ai.model'])?.id;
    if (!wanted) {
      const route = await core.ai.runtime.route('chat', provider, projectId ? { projectId } : {});
      if (route)
        return {
          model: route.model,
          effort: s['ai.effort'] !== 'default' ? s['ai.effort'] : (route.effort ?? 'default'),
          models,
        };
    }
    const model = wanted ?? models.find((m) => m.default)?.id ?? models[0]?.id ?? '';
    return { model, effort: s['ai.effort'], models };
  }

  async function ensureSession(chapter: HomeChapterRow) {
    const servers = deps.mcpServers?.(projectId ?? undefined);
    const serversKey = JSON.stringify(Object.entries(servers ?? {}).sort(([a], [b]) => a.localeCompare(b)));
    if (
      live &&
      (live.chapterId !== chapter.id || live.memoryVersion !== memoryVersion || live.servers !== serversKey)
    )
      await closeSession();
    if (live) return live;
    const provider = core.ai.runtime.providerFor(chapter.agentProvider ?? settings()['ai.provider'], 'home');
    const { model, effort: routed } = await modelFor(provider);
    // The chapter's own effort when it has one; else the one its model was chosen with.
    const effort = (chapter.effort ?? (chapter.model && chapter.model !== model ? 'default' : routed)) as
      Effort | 'default';
    const subagents = core.ai.runtime.subagentsFor(projectId ? { projectId } : {}, provider);
    const project = projectId ? core.projects.summary(projectId) : null;
    const instructions = [
      HOME_INSTRUCTIONS,
      project ? projectInstructions(projectLabel(project), project.id) : APP_DASHBOARD_INSTRUCTIONS,
      SERVER_SETUP_RULES,
      builder ? '' : SETUP_CARD_RULES,
      builder ? BUILDER_INSTRUCTIONS : '',
      DASHBOARD_SUGGESTION_RULES,
      // How the person builds: a Vibe coder gets plain words and a security check suggested.
      experienceInstructions(settings()['experience.mode'], settings()['experience.complexity']),
      // The name they gave in setup, if any. Plain text, capped at 40 characters by the setting.
      settings()['you.name'].trim()
        ? `The person you work with is called ${JSON.stringify(settings()['you.name'].trim())}. Use the name now and then, never in every reply.`
        : '',
      memoryBlock(store.memory()),
      deps.mcpInstructions?.(projectId ?? undefined) ?? '',
      chapter.handover && !chapter.agentSessionId
        ? `This chapter carries on from an earlier one. Its handover:\n${chapter.handover}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    if (!provider.capabilities.hostTools)
      throw new StruktError(
        'UNAVAILABLE',
        `${provider.displayName} can't run Strukt's tools, so it can't be Home.`,
      );
    // Home's own folder: the agent runs there and keeps nothing else. A new install has none yet.
    mkdirSync(deps.cwd, { recursive: true });
    const session = provider.startSession({
      cwd: deps.cwd,
      model: chapter.model || model,
      ...(effort !== 'default' ? { effort } : {}),
      ...(chapter.agentSessionId ? { resume: chapter.agentSessionId } : {}),
      ...(chapter.usageMark ? { usageBaseline: chapter.usageMark } : {}),
      instructions,
      env: { STRUKT_PROCESS: projectId ? 'project-chat' : 'home' },
      hostTools: {
        server: 'strukt',
        tools: tools(),
        only: true,
        // An agent that reaches these over MCP (D23): a refused token is an event.
        onRejected: (r) =>
          void deps.database.events.append({
            type: 'ai.host_tools_rejected',
            subjectType: 'home',
            subjectId: projectId ?? 'home',
            data: { reason: r.reason, provider: provider.id },
          }),
      },
      // Without a requirement the agent's own default refuses every MCP tool (reads too).
      toolPermit: sessionPermit(),
      // A project chat works with its project's MCP servers, as its spaces do; Home with the
      // app-wide ones only.
      ...(servers ? { mcpServers: servers } : {}),
      // Several helpers at once, up to the Settings cap; the requirement counts them.
      ...(subagents ? { subagents } : {}),
    });
    live = {
      session,
      events: session.events[Symbol.asyncIterator](),
      chapterId: chapter.id,
      provider,
      model: chapter.model || model,
      memoryVersion,
      servers: serversKey,
      resumed: Boolean(chapter.agentSessionId),
    };
    store.updateChapter(chapter.id, { agentProvider: provider.id, model: chapter.model || model });
    return live;
  }

  /** What this chat runs on now, and what it could run on: for the composer's picker. */
  async function modelChoice() {
    const chapter = openChapter();
    const provider = core.ai.runtime.providerFor(chapter.agentProvider ?? settings()['ai.provider'], 'home');
    const { model, effort: routed, models } = await modelFor(provider);
    const effort = (chapter.effort ?? (chapter.model && chapter.model !== model ? 'default' : routed)) as
      Effort | 'default';
    return {
      // An experimental provider shows only while it is on, and only when it can be Home (ADR 0034).
      providers: core.ai.registry
        .list('agent')
        .filter((m) => {
          const caps = core.ai.registry.find('agent', m.id)?.capabilities;
          if (!caps?.hostTools) return false;
          return !core.ai.registry.experimental('agent', m.id) || whyNotIn(caps, 'home') === null;
        })
        .map((m) => {
          const experimental = core.ai.registry.experimental('agent', m.id);
          const caps = core.ai.registry.find('agent', m.id)?.capabilities;
          return {
            id: m.id,
            label: experimental ? experimentalLabel(m.displayName) : m.displayName,
            // What it can't do yet (D23.6).
            ...(experimental && caps ? { gaps: pickerNote(caps, 'home').gaps } : {}),
          };
        }),
      provider: provider.id,
      model: chapter.model || model,
      effort: effort === 'default' ? null : effort,
      effortSupported: provider.capabilities.effort,
      models,
    };
  }

  /** Switches the model (and effort) of the open chapter, live when a session is open. */
  async function setModel(input: z.input<typeof ChatModelInput>) {
    assertOn();
    const { model, effort } = ChatModelInput.parse(input);
    const chapter = openChapter();
    const provider = core.ai.runtime.providerFor(chapter.agentProvider ?? settings()['ai.provider'], 'home');
    const info = (await core.ai.runtime.modelsOf(provider)).find((m) => m.id === model);
    if (!info) throw new StruktError('INVALID_INPUT', `${provider.displayName} has no model ${model}.`);
    if (effort && !info.efforts.includes(effort))
      throw new StruktError('INVALID_INPUT', `${info.label} doesn't take effort ${effort}.`);
    store.updateChapter(chapter.id, { model, effort: effort ?? null });
    if (live && live.chapterId === chapter.id) {
      live.model = model;
      await live.session.setModel(model, effort);
    }
    return modelChoice();
  }

  /** Setup cards other than servers: a tracker link, this chat's model, a mapping, a ticket. */
  const setup = createSetupCards({
    core,
    projectId: projectId ?? null,
    call: deps.call,
    card: (title, found) => card('setup', title, found),
    modelChoice,
    setModel,
  });

  /**
   * Switches the AI provider. A chapter that has talked already can't move to another provider's
   * session, so a new chapter starts with the last messages carried over.
   */
  async function setProvider(input: z.input<typeof ChatProviderInput>) {
    assertOn();
    const { provider: id } = ChatProviderInput.parse(input);
    const provider = core.ai.registry.find('agent', id);
    if (!provider) throw new StruktError('NOT_FOUND', `There is no AI provider called ${id}.`);
    if (!provider.capabilities.hostTools)
      throw new StruktError(
        'UNAVAILABLE',
        `${provider.displayName} can't run Strukt's tools, so it can't run this chat.`,
      );
    const why = core.ai.registry.experimental('agent', provider.id)
      ? whyNotIn(provider.capabilities, 'home')
      : null;
    if (why) throw new StruktError('UNAVAILABLE', `${provider.displayName}: ${why}`);
    if (running) throw new StruktError('CONFLICT', 'The chat is still answering. Wait for it, or stop it.');
    let chapter = openChapter();
    if ((chapter.agentProvider ?? settings()['ai.provider']) === provider.id) return modelChoice();
    if (chapter.turns > 0)
      chapter = await newChapter({
        handover: `Switched to ${provider.displayName}. Carry on from the last messages.`,
        carryLastMessages: true,
      });
    await closeSession();
    store.updateChapter(chapter.id, { agentProvider: provider.id, model: null, effort: null });
    return modelChoice();
  }

  /**
   * Starts work that has a model of its own (TASK_MODELS): in a fresh chapter, so the chat you
   * were having keeps its model and its context stays on this work.
   */
  async function startTask(task: keyof typeof TASK_MODELS, title: string) {
    let chapter = openChapter();
    if (chapter.turns > 0) chapter = await newChapter({ title, handover: `Started for: ${title}.` });
    const provider = core.ai.runtime.providerFor(chapter.agentProvider ?? settings()['ai.provider'], 'home');
    const want = TASK_MODELS[task];
    const info = (await core.ai.runtime.modelsOf(provider)).find((m) => m.id === want.model);
    if (!info) return; // Another provider: its own default.
    await closeSession();
    store.updateChapter(chapter.id, {
      model: info.id,
      effort: info.efforts.includes(want.effort) ? want.effort : null,
    });
  }

  async function closeSession() {
    const l = live;
    live = null;
    await l?.session.close().catch((e: unknown) => onError(e, 'closing the Home session'));
  }

  /** Decisions on Home's cards since your last message, told to the model with the next one. */
  function decisionNotes(chapterId: string): string {
    const lastUser = [...store.messages(chapterId)]
      .reverse()
      .find((m) => m.kind === 'user' && !m.data.pending);
    const since = lastUser?.at ?? 0;
    const decided = store.actions().filter(
      (a) =>
        a.decidedAt !== null &&
        a.decidedAt >= since &&
        a.status !== 'pending' &&
        a.status !== 'running' &&
        // A pick arrives as the user's own message.
        a.kind !== 'choose',
    );
    if (!decided.length) return '';
    const lines = decided.map((a) => {
      if (a.status === 'declined') return `- The user declined "${a.title}". It did not run.`;
      if (a.status === 'failed')
        return `- "${a.title}" was confirmed but failed: ${a.error ?? 'no reason given'}.`;
      return `- The user confirmed "${a.title}" and it ran: ${toolText(a.result).slice(0, 600)}`;
    });
    return `<decisions>\n${lines.join('\n')}\n</decisions>\n\n`;
  }

  /**
   * Waits for the agent's next event, or ends the turn: Stop (`signal`), no word for
   * `TURN_STALL_MS`, or a connection that dropped and didn't pick up (`RECONNECT_GRACE_MS` after
   * it is back, `OFFLINE_TURN_MS` while it stays down). Any event clears a drop.
   */
  function nextEvent(
    events: AsyncIterator<AgentEvent>,
    signal: AbortSignal,
    watch: { lastAt: number; droppedAt: number | null; backAt: number | null },
  ): Promise<IteratorResult<AgentEvent>> {
    const interrupts = core.interrupts;
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const offs: (() => void)[] = [];
      const done = () => {
        clearTimeout(timer);
        for (const off of offs) off();
        signal.removeEventListener('abort', onAbort);
      };
      const arm = () => {
        clearTimeout(timer);
        const at = now();
        let until = watch.lastAt + TURN_STALL_MS;
        let why: 'stalled' | 'dropped' = 'stalled';
        if (watch.droppedAt !== null) {
          const lost =
            watch.backAt !== null ? watch.backAt + RECONNECT_GRACE_MS : watch.droppedAt + OFFLINE_TURN_MS;
          if (lost < until) {
            until = lost;
            why = 'dropped';
          }
        }
        timer = setTimeout(
          () => {
            done();
            reject(new TurnLost(why));
          },
          Math.max(0, until - at),
        );
        timer.unref?.();
      };
      const onAbort = () => {
        done();
        reject(new CallStoppedError());
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      if (interrupts) {
        offs.push(
          interrupts.onInterrupt((_reason, at) => {
            watch.droppedAt ??= at;
            watch.backAt = null;
            arm();
          }),
          interrupts.onBack((at) => {
            if (watch.droppedAt === null) return;
            watch.backAt = at;
            arm();
          }),
        );
      }
      arm();
      events.next().then(
        (r) => {
          done();
          watch.lastAt = now();
          watch.droppedAt = null;
          watch.backAt = null;
          resolve(r);
        },
        (e: unknown) => {
          done();
          reject(e as Error);
        },
      );
    });
  }

  /** Closes a session that may still be in the middle of a turn: its late events go nowhere. */
  function detach(l: NonNullable<typeof live>) {
    if (live === l) live = null;
    void l.session.close().catch((e: unknown) => onError(e, 'closing the Home session'));
  }

  async function runTurn(
    chapter: HomeChapterRow,
    prompt: string,
    signal: AbortSignal,
    retry = false,
  ): Promise<void> {
    const l = await abortable(ensureSession(chapter), signal);
    // The saved session is gone (a failure before the agent took it up says so): a new one, once.
    const lost = (error: string) => !retry && l.resumed && isLostSession(error);
    const startOver = async (): Promise<void> => {
      if (live === l) await closeSession();
      store.updateChapter(chapter.id, { agentSessionId: null, usageMark: null });
      store.append(chapter.id, 'system', SESSION_LOST_NOTE, { sessionLost: true });
      return runTurn(store.chapter(chapter.id), prompt, signal, true);
    };
    // A project's chat and dashboard builder count as its setup (Activity and the project's page).
    const call = core.calls.start({
      kind: 'turn',
      service: l.provider.id,
      name: builder ? 'Dashboard builder' : projectId ? 'Project chat' : 'Home',
      purpose: builder ? 'setup:dashboard' : projectId ? 'setup:chat' : 'home',
      ...(projectId ? { projectId } : {}),
      model: l.model,
    });
    const toolSeq = new Map<string, number>();
    let failure: string | null = null;
    let first = true;
    let ended = false;
    const watch = { lastAt: now(), droppedAt: null as number | null, backAt: null as number | null };
    streaming = '';
    try {
      l.session.send({ text: prompt });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (!lost(text)) throw error;
      call.end({ outcome: 'error', error: text });
      return startOver();
    }
    for (;;) {
      let next: IteratorResult<AgentEvent>;
      try {
        next = await nextEvent(l.events, signal, watch);
      } catch (error) {
        // Stopped, or the stream died: the turn ends now, whatever the agent does later.
        detach(l);
        streaming = '';
        if (error instanceof TurnLost) {
          const text = LOST_TURN[error.why];
          store.append(chapter.id, 'error', text, { code: 'connection' });
          call.end({ outcome: 'error', error: text });
        } else call.end({ outcome: 'interrupted' });
        return;
      }
      if (next.done) {
        failure ??= 'The Home session ended.';
        if (live === l) live = null;
        break;
      }
      const e = next.value;
      if (first && (e.type === 'delta' || e.type === 'text')) {
        call.firstByte();
        first = false;
      }
      if (e.type === 'session') {
        l.resumed = false;
        store.updateChapter(chapter.id, { agentSessionId: e.sessionId });
      } else if (e.type === 'delta') streaming += e.text;
      else if (e.type === 'text') {
        streaming = '';
        store.append(chapter.id, 'assistant', e.text);
      } else if (e.type === 'tool_use') {
        const name = e.name.replace(/^mcp__strukt__/, '');
        const row = store.append(chapter.id, 'tool', name, {
          toolUseId: e.id,
          input: (e.input ?? {}) as Json,
        });
        toolSeq.set(e.id, row.seq);
      } else if (e.type === 'tool_result') {
        helpers.delete(e.toolUseId);
        const seq = toolSeq.get(e.toolUseId);
        const row =
          seq !== undefined ? store.messages(chapter.id, { after: seq - 1, limit: 1 })[0] : undefined;
        if (row)
          store.updateMessage(row.seq, {
            data: { ...row.data, ok: e.ok, output: e.output.slice(0, TOOL_OUTPUT_KEPT) },
          });
      } else if (e.type === 'usage_limit') {
        const at = e.resetsAt
          ? ` It resets at ${new Date(e.resetsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
          : '';
        store.append(chapter.id, 'error', `${e.message}${at}`, {
          code: e.limit === 'spending limit' ? 'billing' : 'rate_limit',
        });
      } else if (e.type === 'notice') store.append(chapter.id, 'system', e.message, { notice: true });
      else if (e.type === 'error') {
        failure = e.message;
        store.append(chapter.id, 'error', e.message, e.code ? { code: e.code } : {});
      } else if (e.type === 'result') {
        if (!e.ok && e.reason !== 'interrupted')
          failure ??= e.errors?.join(' ') ?? `The answer ended early (${e.reason}).`;
        // The model list may need the network: a missing price costs nothing, a hang would.
        const models = await abortable(core.ai.runtime.modelsOf(l.provider), signal).catch(
          () => [] as ModelInfo[],
        );
        const prices = Object.fromEntries(models.map((m) => [m.id, m.price]));
        const cost = costOf(e.usage, prices);
        const current = store.chapter(chapter.id);
        store.updateChapter(chapter.id, {
          turns: current.turns + 1,
          costUsd: current.costUsd + cost,
          ...(e.totals ? { usageMark: e.totals } : {}),
        });
        call.end({
          outcome: e.ok ? 'ok' : e.reason === 'interrupted' ? 'interrupted' : 'error',
          usage: e.usage,
          costUsd: cost,
        });
        ended = true;
        break;
      }
    }
    // A stopped turn sends no result for its helpers: they no longer count against the cap.
    for (const id of toolSeq.keys()) helpers.delete(id);
    if (failure && !ended) call.end({ outcome: 'error', error: failure });
    if (failure && lost(failure) && !signal.aborted) return startOver();
    streaming = '';
    if (signal.aborted) return;
    if (live?.provider.capabilities.contextUsage) {
      const session = live.session;
      const c = await deadline(() => session.contextUsage(), {
        timeoutMs: CONTEXT_READ_MS,
        signals: [signal],
      }).catch(() => null);
      if (c) store.updateChapter(chapter.id, { contextUsed: c.used, contextWindow: c.window });
    }
    // Past the threshold with "start it automatically" on: the next message opens a new chapter.
    const s = settings();
    const after = store.chapter(chapter.id);
    if (
      s['home.autoChapter'] &&
      after.contextWindow &&
      (after.contextUsed / after.contextWindow) * 100 >= s['ai.suggestChapterAt']
    )
      await newChapter({ carryTodos: true, carryLastMessages: true }).catch((e: unknown) =>
        onError(e, 'starting a Home chapter'),
      );
  }

  /** The project chat's scope for its snapshot: usage today and in 30 days, and its servers. */
  async function scope(): Promise<ProjectScope | undefined> {
    if (!projectId) return undefined;
    const month = await core.usage.projectReport({ projectId, period: 'month' }, now()).catch(() => null);
    return {
      projectId,
      ...(month ? { usage: { todayUsd: month.days.at(-1)?.costUsd ?? 0, monthUsd: month.costUsd } } : {}),
      ...(deps.servers ? { servers: deps.servers(projectId) } : {}),
    };
  }

  async function send(input: z.input<typeof HomeSendInput>, guide = '') {
    assertOn();
    const { text } = HomeSendInput.parse(input);
    if (running || claimed)
      throw new StruktError('CONFLICT', 'Home is still answering. Wait for it, or stop it.');
    // Held until the turn starts, so a second send in the meantime can't start another turn.
    claimed = true;
    let chapter: HomeChapterRow;
    let message: HomeMessageRow;
    let prompt: string;
    try {
      await rollover();
      chapter = openChapter();
      const notes = decisionNotes(chapter.id);
      message = store.append(chapter.id, 'user', text);
      const project = await scope();
      const snapshot = buildSnapshot(
        { core, features, ...(deps.vitals ? { vitals: deps.vitals } : {}), now },
        { homeCards: pendingCards(), ...(project ? { project } : {}) },
      );
      prompt = `${snapshotBlock(snapshot)}${notes}${guide}${text}`;
    } finally {
      claimed = false;
    }
    const control = { tools: new AbortController(), turn: new AbortController() };
    turnControl = control;
    running = runTurn(chapter, prompt, control.turn.signal)
      .catch((error: unknown) => {
        // Stopped before the session was even ready: nothing to say.
        if (isCallStopped(error)) return;
        onError(error, 'a Home turn');
        store.append(chapter.id, 'error', error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (turnControl === control) turnControl = null;
        running = null;
      });
    return { seq: message.seq, chapterId: chapter.id };
  }

  /**
   * Stop: cuts the calls the turn's tools are making, asks the agent to stop, and waits at most
   * `STOP_GRACE_MS` for it to confirm. Past that the turn ends anyway and the session is closed
   * (the next message resumes it). It always clears the turn, with a live stream or without.
   */
  async function stop() {
    const control = turnControl;
    const turn = running;
    if (!control || !turn) return { ok: true as const };
    control.tools.abort(new CallStoppedError('You stopped the chat.'));
    const l = live;
    if (l) void l.session.interrupt().catch((e: unknown) => onError(e, 'stopping Home'));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), STOP_GRACE_MS)));
    const how = await Promise.race([turn.then(() => 'ended' as const), late]);
    clearTimeout(timer);
    if (how === 'late') {
      control.turn.abort(new CallStoppedError('You stopped the chat.'));
      await turn;
    }
    return { ok: true as const };
  }

  // Cards -----------------------------------------------------------------------------------

  async function confirm(input: z.input<typeof HomeConfirmInput>) {
    assertOn();
    const data = HomeConfirmInput.parse(input);
    const action = store.action(data.actionId);
    if (action.status !== 'pending') throw new StruktError('CONFLICT', 'That card was already answered.');
    if (action.kind === 'choose' && running)
      throw new StruktError('CONFLICT', 'The chat is still answering. Wait for it, or stop it.');
    store.updateAction(action.id, { status: 'running', decidedAt: now() });
    const chapterId = action.chapterId ?? openChapter().id;
    try {
      let result: unknown;
      const found = (action.found ?? {}) as Record<string, Json>;
      if (action.kind === 'add_server') {
        result = data.done?.serverId
          ? await addedInFlow(data.done.serverId)
          : await confirmAddServer(found, data.secrets ?? {});
        store.append(chapterId, 'system', `Added ${String(found.displayName)} after you confirmed it.`, {
          actionId: action.id,
        });
      } else if (action.kind === 'server_secret') {
        const names = (found.names as string[] | undefined) ?? [];
        const add = found.add === true;
        const id = String(found.serverId);
        let view: unknown;
        if (data.fromEnv) {
          // Only a file and variable the card offered: the engine reads it once, to the Keychain.
          const offered = (
            (found.fromEnv ?? []) as { projectId: string; path: string; variable: string }[]
          ).some(
            (o) =>
              o.projectId === data.fromEnv!.projectId &&
              o.path === data.fromEnv!.path &&
              o.variable === data.fromEnv!.variable,
          );
          if (!offered) throw new StruktError('INVALID_INPUT', 'That file wasn’t offered on this card.');
          view = await deps.call('mcp.useEnvSecret', {
            id,
            name: names[0],
            variable: data.fromEnv.variable,
            projectId: data.fromEnv.projectId,
            path: data.fromEnv.path,
            confirmed: true,
          });
          result = serverOutcome(view);
          store.append(
            chapterId,
            'system',
            `Copied ${data.fromEnv.variable} from ${data.fromEnv.path} to the Keychain.`,
            { actionId: action.id },
          );
        } else {
          // A server that names no secret yet takes the one you named on the card.
          const given = Object.entries(data.secrets ?? {}).filter(
            ([n, v]) => (add ? true : names.includes(n)) && v.trim(),
          );
          if (!given.length) throw new StruktError('INVALID_INPUT', 'Type the value first.');
          for (const [name, value] of given)
            view = await deps.call(add ? 'mcp.addSecret' : 'mcp.setSecret', { id, name, value });
          result = serverOutcome(view);
          store.append(chapterId, 'system', `Saved ${given.map(([n]) => n).join(', ')} to the Keychain.`, {
            actionId: action.id,
          });
        }
      } else if (action.kind === 'setup') {
        const out = await setup.confirm(action, data);
        result = out.result;
        store.append(chapterId, 'system', out.note, { actionId: action.id });
      } else if (action.kind === 'choose') {
        const options = (found.options as { id: string; title: string }[] | undefined) ?? [];
        const picked = options.filter((o) => data.choice?.includes(o.id));
        if (!picked.length) throw new StruktError('INVALID_INPUT', 'Pick one first.');
        if (!found.multiple && picked.length > 1) throw new StruktError('INVALID_INPUT', 'Pick only one.');
        result = { picked: picked.map((o) => o.id) };
        store.updateAction(action.id, { status: 'done', result: result as Json });
        const sent = await send({ text: picked.map((o) => o.title).join(', ') });
        // The card shows the pick: the message marks it, so the chat shows it once.
        store.updateMessage(sent.seq, { data: { pick: action.id } });
        return store.action(action.id);
      } else if (action.kind === 'approval') {
        const resolve = approvals.get(action.id);
        if (!resolve) throw new StruktError('CONFLICT', 'The chat stopped waiting for this. Ask it again.');
        approvals.delete(action.id);
        const tool = typeof found.tool === 'string' ? found.tool : '';
        if (data.always && tool) deps.core.alwaysAllow.add(projectId ?? HOME_SCOPE, tool);
        resolve(true);
        result = { allowed: true, ...(data.always && tool ? { always: true } : {}) };
        store.append(chapterId, 'system', `Allowed "${action.title.replace(/\?$/, '')}".`, {
          actionId: action.id,
        });
      } else if (action.kind === 'call') {
        // A card runs only a procedure that still asks first: never a `never` one, whatever
        // the card holds (an older card, a changed tier).
        const tier = deps.procedures().find((p) => p.path === action.path)?.meta?.tier;
        if (tier !== 'confirm')
          throw new StruktError(
            'UNAVAILABLE',
            `"${action.title}" can't run from a chat. Do it yourself in Strukt.`,
          );
        result = await deps.call(action.path!, action.input);
        // The builder's plan and change cards say what was built: no line under them.
        if (!(builder && action.path?.startsWith('dashboardBuilder.')))
          store.append(chapterId, 'system', `Ran "${action.title}" after you confirmed it.`, {
            actionId: action.id,
          });
      } else {
        const base = action.input as Record<string, Json>;
        const e = data.edits ?? {};
        const title = e.title ?? String(base.title);
        const projectId = e.projectId ?? String(base.projectId);
        const brief = e.brief ?? String(base.brief ?? '');
        const stackedOn =
          e.stackedOn === undefined ? (base.stackedOn as string | undefined) : (e.stackedOn ?? undefined);
        const autonomy = e.autonomy ? { autonomy: e.autonomy } : {};
        if (data.start === 'queue') {
          result = await deps.call('queue.addBrief', { title, projectId, instructions: brief, ...autonomy });
          store.append(chapterId, 'system', `Added "${title}" to the queue.`, { actionId: action.id });
        } else {
          const space = (await deps.call('spaces.create', {
            projectId,
            title,
            brief,
            start: data.start,
            ...(base.ticket ? { ticket: base.ticket } : {}),
            ...(stackedOn ? { stackedOn } : {}),
            ...autonomy,
          })) as { id: string; memoryNote?: string };
          result = { spaceId: space.id, ...(space.memoryNote ? { memoryNote: space.memoryNote } : {}) };
          store.append(chapterId, 'system', `Created "${title}".`, {
            actionId: action.id,
            spaceId: space.id,
            receipt: [`Created "${title}"`, "Brief saved to the space's notes"],
          });
        }
      }
      return store.updateAction(action.id, { status: 'done', result: (result ?? null) as Json });
    } catch (error) {
      // Something to fill in first (a value, a pick, the ticket the dialog files): nothing ran,
      // so the card waits for you again instead of failing for good.
      if (error instanceof StruktError && error.code === 'INVALID_INPUT') {
        store.updateAction(action.id, { status: 'pending', decidedAt: null });
        throw error;
      }
      // A server's error can echo what it was given: never a secret you typed.
      const why = redact(error instanceof Error ? error.message : String(error), data.secrets);
      store.append(chapterId, 'error', `"${action.title}" failed: ${why}`, { actionId: action.id });
      return store.updateAction(action.id, { status: 'failed', error: why });
    }
  }

  /** A server you added in Add an MCP server, opened from the card: checked, then recorded. */
  async function addedInFlow(serverId: string) {
    const all = projectId
      ? ((await deps.call('mcp.forProject', { projectId })) as ServerList).servers
      : ((await deps.call('mcp.list', undefined)) as ServerList['servers']);
    const view = all.find((x) => x.id === serverId);
    if (!view) throw new StruktError('NOT_FOUND', "That server isn't added.");
    return serverOutcome(view);
  }

  /** What a card keeps of an added server: its id and state, never a secret. */
  function serverOutcome(view: unknown) {
    const v = (view ?? {}) as Partial<McpStateInput>;
    return { serverId: v.id ?? null, status: v.status ?? null, error: v.error ?? null };
  }

  /** Add server: the repo's entry or the registry's, exactly as the card showed it. */
  async function confirmAddServer(found: Record<string, Json>, secrets: Record<string, string>) {
    if (found.mode === 'state') return { serverId: found.serverId };
    const names = (found.secrets as string[] | undefined) ?? [];
    const given = Object.fromEntries(
      Object.entries(secrets).filter(([n, v]) => names.includes(n) && v.trim()),
    );
    if (found.mode === 'repo') {
      if (!projectId) throw new StruktError('INVALID_INPUT', 'Repo servers are added from a project.');
      return serverOutcome(
        await deps.call('mcp.confirmFromRepo', {
          projectId,
          key: found.key,
          hash: found.hash,
          secrets: given,
          confirmed: true,
        }),
      );
    }
    return serverOutcome(
      await deps.call('mcp.add', {
        displayName: found.displayName,
        source: 'registry',
        registryName: found.registryName,
        config: found.config,
        secrets: given,
        confirmed: true,
        ...(projectId ? { projectId } : {}),
      }),
    );
  }

  function decline(input: z.input<typeof HomeActionIdInput>) {
    assertOn();
    const action = store.action(HomeActionIdInput.parse(input).actionId);
    if (action.status !== 'pending') throw new StruktError('CONFLICT', 'That card was already answered.');
    const declined = store.updateAction(action.id, { status: 'declined', decidedAt: now() });
    // A waiting tool call hears no, and nothing runs.
    approvals.get(action.id)?.(false);
    approvals.delete(action.id);
    return declined;
  }

  // Chapters --------------------------------------------------------------------------------

  /** Open to-dos and questions across spaces, and Home's own cards still waiting. */
  function openTodos(): string[] {
    const n = need();
    return [
      ...n.inbox.map(
        (c) =>
          `${c.kind === 'todo' ? 'To-do' : c.kind === 'question' ? 'Question' : 'Card'} in ${c.space ? `"${c.space}"` : 'Home'}: ${c.title}`,
      ),
      ...n.home.map((c) => `Waiting for your confirmation: ${c.title}`),
    ];
  }

  function localHandover(chapter: HomeChapterRow): string {
    const msgs = store.messages(chapter.id);
    const asked = msgs
      .filter((m) => m.kind === 'user')
      .slice(-6)
      .map((m) => `- You asked: ${m.text.slice(0, 200)}`);
    const did = msgs
      .filter((m) => m.kind === 'system')
      .slice(-6)
      .map((m) => `- ${m.text}`);
    return [...asked, ...did].join('\n') || '- Nothing happened in the last chapter.';
  }

  async function draftHandover(): Promise<{ handover: string; source: 'ai' | 'local' }> {
    const open = store.openChapter();
    if (!open || !open.turns)
      return { handover: open ? localHandover(open) : '- A fresh start.', source: 'local' };
    const small = core.ai.registry.find('small_model');
    if (!small) return { handover: localHandover(open), source: 'local' };
    const lines = store
      .messages(open.id)
      .filter((m) => m.kind === 'user' || m.kind === 'assistant' || m.kind === 'system')
      .slice(-200)
      .map(
        (m) =>
          `${m.kind === 'user' ? 'You' : m.kind === 'assistant' ? 'Home' : 'Strukt'}: ${m.text.slice(0, 1500)}`,
      );
    try {
      const out = await completeTracked(
        small,
        { system: HANDOVER_SYSTEM, prompt: lines.join('\n\n').slice(-60_000), maxTokens: 1200 },
        core.calls,
        { name: 'Home handover' },
      );
      return { handover: out.text.trim() || localHandover(open), source: 'ai' };
    } catch (error) {
      onError(error, 'drafting a Home handover');
      return { handover: localHandover(open), source: 'local' };
    }
  }

  async function newChapter(input: z.input<typeof HomeNewChapterInput> = {}) {
    assertOn();
    const data = HomeNewChapterInput.parse(input);
    if (running) throw new StruktError('CONFLICT', 'Home is still answering. Wait for it, or stop it.');
    const open = store.openChapter();
    let handover = data.handover ?? (open?.turns ? (await draftHandover()).handover : '');
    if (data.carryTodos) {
      const todos = openTodos();
      if (todos.length)
        handover += `\n\nOpen to-dos and questions:\n${todos.map((t) => `- ${t}`).join('\n')}`;
    }
    if (open && data.carryLastMessages) {
      const last = store
        .messages(open.id)
        .filter((m) => m.kind === 'user' || m.kind === 'assistant')
        .slice(-CARRIED_MESSAGES);
      if (last.length)
        handover += `\n\nLast messages, word for word:\n${last.map((m) => `${m.kind === 'user' ? 'You' : 'Home'}: ${m.text.slice(0, 4000)}`).join('\n\n')}`;
    }
    await closeSession();
    if (open) store.updateChapter(open.id, { status: 'closed', endedAt: now(), handover: open.handover });
    const next = store.createChapter({
      ...(data.title ? { title: data.title } : {}),
      handover: handover.trim() || null,
    });
    if (open)
      store.append(next.id, 'system', `Chapter ${next.seq} started. Chapter ${open.seq} is kept in full.`, {
        carried: handover.trim()
          ? handover
              .trim()
              .split('\n')
              .filter((l) => l.startsWith('- '))
              .slice(0, 8)
          : [],
        fromChapter: open.id,
      });
    return next;
  }

  /** The end of the day: a new chapter when the open one started on an earlier day. */
  async function rollover() {
    const open = store.openChapter();
    if (!open || running || !settings()['home.dailyChapter']) return null;
    if (open.day === dayOf(now()) || open.turns === 0) {
      // An empty chapter just moves to today.
      if (open.day !== dayOf(now())) store.updateChapter(open.id, { day: dayOf(now()) });
      return null;
    }
    const d = new Date(now());
    return newChapter({
      title: d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }),
      carryTodos: true,
      carryLastMessages: false,
    });
  }

  // Brief and digests -----------------------------------------------------------------------

  /** Today's brief as one message, or null when it can't be read (no calendar is no reason). */
  function safeTodayBrief(): string | null {
    try {
      return core.today.briefText();
    } catch {
      return null;
    }
  }

  /** The morning brief, once a day after `home.briefAt`. */
  function morningBrief(force = false) {
    const s = settings();
    const at = now();
    if (!force && (!s['home.morningBrief'] || at < todayAt(s['home.briefAt'], at))) return null;
    const last = store.lastOfKind('brief');
    if (!force && last && dayOf(last.at) === dayOf(at)) return null;
    const since = Number(last?.data.untilSeq ?? digestCursor);
    const n = need();
    const d = digestSince(core, Math.min(since, digestCursor), n);
    const text = d.text ?? quietNight(n);
    digestCursor = d.untilSeq;
    // With Today on, the first message of the day is the day's brief (D36.15): meetings, free
    // time, what needs you first and what happened overnight, written from data.
    const today = s['features.today'] ? safeTodayBrief() : null;
    return store.append(
      openChapter().id,
      'brief',
      today ?? `Since you last looked: ${text[0]!.toLowerCase()}${text.slice(1)}`,
      {
        spaceIds: d.spaceIds,
        untilSeq: d.untilSeq,
      },
    );
  }

  /**
   * A brief with nothing new still says what waits on you: the cards, reviews and Work items
   * that were already open, so a quiet night never reads as an empty queue.
   */
  function quietNight(n: NeedsYou): string {
    const parts = [
      n.inbox.length ? `${n.inbox.length} ${n.inbox.length === 1 ? 'card' : 'cards'} from your spaces` : null,
      n.reviews.length ? `${n.reviews.length} ${n.reviews.length === 1 ? 'review' : 'reviews'}` : null,
      n.work.length ? `${n.work.length} Work ${n.work.length === 1 ? 'item' : 'items'}` : null,
      n.home.length ? `${n.home.length} of Home's ${n.home.length === 1 ? 'question' : 'questions'}` : null,
    ].filter((x): x is string => x !== null);
    if (!parts.length) return 'A quiet night: nothing finished, and nothing waits on you.';
    const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
    return `A quiet night: nothing finished. Still waiting on you: ${list}.`;
  }

  /** One message for everything since the last digest, at most every `home.digestMinutes`. */
  function digest(force = false) {
    const minutes = settings()['home.digestMinutes'];
    if (!force && !minutes) return null;
    const last = store.lastOfKind('digest');
    if (!force && last && now() - last.at < minutes * 60_000) return null;
    const d = digestSince(core, digestCursor);
    digestCursor = d.untilSeq;
    if (!d.text) return null;
    return store.append(openChapter().id, 'digest', d.text, { spaceIds: d.spaceIds, untilSeq: d.untilSeq });
  }

  /** Housekeeping: the daily chapter, the morning brief and digests. Runs every few minutes. */
  async function tick() {
    if (!on()) return;
    await rollover();
    morningBrief();
    digest();
  }

  // Reads -----------------------------------------------------------------------------------

  function timeline(input: z.input<typeof HomeTimelineInput> = {}): HomeTimeline {
    const { chapterId, after } = HomeTimelineInput.parse(input);
    const chapters = store.chapters();
    const chapter = chapterId ? store.chapter(chapterId) : (store.openChapter() ?? null);
    const messages = chapter ? store.messages(chapter.id, after !== undefined ? { after } : {}) : [];
    const actionIds = new Set(
      messages.map((m) => m.data.actionId).filter((x): x is string => typeof x === 'string'),
    );
    const actions = store.actions().filter((a) => actionIds.has(a.id));
    const spaceIds = new Set<string>();
    for (const m of messages) {
      if (typeof m.data.spaceId === 'string') spaceIds.add(m.data.spaceId);
      if (Array.isArray(m.data.spaceIds))
        for (const id of m.data.spaceIds) if (typeof id === 'string') spaceIds.add(id);
    }
    for (const a of actions) {
      const r = a.result as { spaceId?: unknown } | null;
      if (r && typeof r.spaceId === 'string') spaceIds.add(r.spaceId);
      const st = (a.found as { stackedOn?: { spaceId?: unknown } } | null)?.stackedOn?.spaceId;
      if (typeof st === 'string') spaceIds.add(st);
    }
    const spaces = core.spaces
      .list({ includeArchived: true })
      .filter((s) => spaceIds.has(s.id))
      .map((s) => ({
        id: s.id,
        title: s.title,
        status: s.status,
        phase: s.phase,
        projectId: s.projectId,
        branch: s.branch,
      }));
    const used = chapter?.contextUsed ?? 0;
    const window = chapter?.contextWindow ?? 0;
    const percent = window ? Math.round((used / window) * 100) : 0;
    const s = settings();
    return {
      on: on(),
      chapter,
      chapters: chapters.map((c) => ({
        id: c.id,
        seq: c.seq,
        title: c.title,
        status: c.status,
        turns: c.turns,
        day: c.day,
        startedAt: c.startedAt,
        endedAt: c.endedAt,
      })),
      messages,
      actions,
      spaces,
      running: Boolean(running) && chapter?.status === 'open',
      streaming: chapter?.status === 'open' ? streaming : '',
      context: { used, window, percent },
      suggestChapter: Boolean(
        chapter?.status === 'open' &&
        s['home.suggestChapter'] &&
        window &&
        percent >= s['ai.suggestChapterAt'],
      ),
    };
  }

  /**
   * "Explore this server": asks the project chat to read an MCP server's tools and say what
   * could be watched, calling none of them. Building dashboards from it comes with D18.7.
   */
  async function explore(input: z.input<typeof ExploreServerInput>) {
    const { server } = ExploreServerInput.parse(input);
    if (!projectId) throw new StruktError('INVALID_INPUT', 'Exploring a server happens in a project chat.');
    return send(
      { text: `Explore the ${server} server.` },
      `<explore server="${clean(server)}">Read its tool list with mcp_tools. Call none of its tools. Then ask what the user wants to see; a dashboard from it is sampled with dashboardBuilder_sample and proposed with dashboardBuilder_build.</explore>\n\n`,
    );
  }

  /**
   * "Build with AI" on the Dashboards tab: starts a dashboard conversation in the project chat,
   * from one server's tools or about one existing dashboard. Nothing is called or saved yet.
   */
  async function dashboard(input: z.input<typeof DashboardChatInput> = {}) {
    const parsed = DashboardChatInput.parse(input);
    const { server } = parsed;
    // A builder chat kept for one dashboard always talks about that one.
    const dashboardId = boundDashboard ?? parsed.dashboardId;
    assertOn();
    if (running || claimed)
      throw new StruktError('CONFLICT', 'The chat is still answering. Wait for it, or stop it.');
    claimed = true;
    try {
      // The builder keeps its conversation: a start goes on in it. Other chats start this
      // work in a fresh chapter.
      if (!builder || !store.openChapter()?.turns) await startTask('dashboard', 'Dashboards');
    } finally {
      claimed = false;
    }
    // In Home, an app dashboard (D18.9): no project, each source names its own.
    if (dashboardId) {
      const spec = projectId
        ? core.dashboardFiles.get(projectId, dashboardId)
        : core.appDashboardFiles.get(dashboardId);
      if (!spec) throw new StruktError('NOT_FOUND', `There is no dashboard called ${dashboardId}.`);
      return send(
        { text: `Change the dashboard ${spec.title}.` },
        `<dashboard id="${dashboardId}"${projectId ? '' : ' app="true"'}>Read it with dashboards_get${projectId ? '' : ' (projectId null)'} and ask what to change. Propose changes with dashboardBuilder_change; nothing is saved until the user confirms the card.</dashboard>\n\n`,
      );
    }
    if (server)
      return send(
        { text: `Make a dashboard from the ${server} server.` },
        `<dashboard server="${clean(server)}">Read its tool list with mcp_tools and dashboardBuilder_catalog. Call none of its tools yourself. Then check them with server_states, then sample its read-only tools with dashboardBuilder_sample, then offer 3 to 5 dashboards with offer_choices (style cards, multiple true), each with a title, what it shows, one line on why, its widgets, the sampled fields it charts and the tools it reads. Offer only what the sampled fields can show. Once the user picks, propose with dashboardBuilder_build.</dashboard>\n\n`,
      );
    return send(
      { text: 'Suggest dashboards from my servers.' },
      projectId
        ? '<dashboard>Find the MCP servers this project reaches with mcp_forProject, read their tools with mcp_tools and read dashboardBuilder_catalog. Call none of their tools yourself. Then check them with server_states, then sample their read-only tools with dashboardBuilder_sample, then offer 3 to 5 dashboards with offer_choices (style cards, multiple true), each with a title, what it shows, one line on why, its widgets, the sampled fields it charts and the tools it reads. Offer only what the sampled fields can show. Once the user picks, propose with dashboardBuilder_build. With no server, call propose_server for the service the user names, never give steps.</dashboard>\n\n'
        : '<dashboard app="true">An app dashboard, with projectId null. Find the servers with mcp_list and mcp_forProject, read their tools with mcp_tools and read dashboardBuilder_catalog. Call none of their tools yourself. Then check them with server_states, then sample their read-only tools with dashboardBuilder_sample, then offer 3 to 5 dashboards with offer_choices (style cards, multiple true), each with a title, what it shows, one line on why, its widgets, the sampled fields it charts and the tools it reads. Offer only what the sampled fields can show. Once the user picks, propose with dashboardBuilder_build.</dashboard>\n\n',
    );
  }

  /** Each message in a dashboard's builder chat says which dashboard it is about. */
  function boundGuide(): string {
    if (!boundDashboard) return '';
    return `<dashboard id="${boundDashboard}"${projectId ? '' : ' app="true"'}>This chat is about this dashboard. Read it with dashboards_get${projectId ? '' : ' (projectId null)'} before changing it, and propose changes with dashboardBuilder_change.</dashboard>\n\n`;
  }

  /**
   * The builder's Clear chat: stops an answer, then forgets the conversation and its cards. The
   * next start begins a new chat. The dashboard itself stays as it is.
   */
  async function clear() {
    if (!builder) throw new StruktError('INVALID_INPUT', 'Only a dashboard builder chat can be cleared.');
    await stop();
    await closeSession();
    store.clear();
    return { ok: true as const };
  }

  // Spaces today reads the day's events: kept for half a minute, since Overview asks every few
  // seconds and the lanes move by minutes.
  let todayCache: { at: number; value: ReturnType<typeof spacesToday> } | null = null;
  const TODAY_CACHE_MS = 30_000;
  function today(at: number) {
    if (!todayCache || at - todayCache.at >= TODAY_CACHE_MS || at < todayCache.at)
      todayCache = { at, value: spacesToday(core, at) };
    return todayCache.value;
  }

  function overview() {
    const n = need();
    const spaces = core.spaces.list({});
    const queuedItems = features('work') ? core.queue.list({}) : [];
    const at = now();
    // Today's morning brief, when it has been written today.
    const last = settings()['home.morningBrief'] ? store.lastOfKind('brief') : undefined;
    const brief = last && dayOf(last.at) === dayOf(at) ? { text: last.text, at: last.at } : null;
    return {
      needsYou: n,
      spaces,
      queuedItems,
      vitals: deps.vitals?.() ?? null,
      brief,
      today: today(at),
    };
  }

  return {
    store,
    tools,
    /** The project this chat belongs to; null for Home. */
    projectId,
    send: (input: z.input<typeof HomeSendInput>) => send(input, boundGuide()),
    explore,
    dashboard,
    modelChoice,
    setModel,
    setProvider,
    stop,
    confirm,
    decline,
    timeline,
    overview,
    needsYou: need,
    snapshot: () =>
      buildSnapshot(
        { core, features, ...(deps.vitals ? { vitals: deps.vitals } : {}), now },
        { homeCards: pendingCards() },
      ),
    chapters: {
      draftHandover,
      start: newChapter,
      rollover,
    },
    memory: {
      list: () => store.memory(),
      add(input: z.input<typeof MemoryAddInput>) {
        const data = MemoryAddInput.parse(input);
        memoryVersion++;
        return store.addMemory({ ...data, source: 'you' });
      },
      update(input: z.input<typeof MemoryUpdateInput>) {
        const { memoryId, ...patch } = MemoryUpdateInput.parse(input);
        memoryVersion++;
        return store.updateMemory(memoryId, patch);
      },
      remove(input: z.input<typeof MemoryIdInput>) {
        store.removeMemory(MemoryIdInput.parse(input).memoryId);
        memoryVersion++;
        return { ok: true as const };
      },
    },
    morningBrief,
    digest,
    tick,
    /** Resolves when the running turn ends. */
    idle: async () => {
      await running;
    },
    clear,
    /** The builder's dashboard, or null for a new one (and for other chats). */
    dashboardId: boundDashboard,
    /** Closes the agent session while idle; the chapter resumes it on the next message. */
    async release() {
      if (!running && !claimed) await closeSession();
    },
    isRunning: () => Boolean(running),
    async shutdown() {
      const answering = running ? openChapter().id : null;
      await stop();
      // A turn the engine stopped ends with no answer: say so, so it doesn't look finished.
      if (answering) store.append(answering, 'system', ENGINE_STOPPED_TURN);
      await closeSession();
    },
  };
}
type Chat = ReturnType<typeof createChat>;

/** Under a turn the engine stopped in the middle of (a restart or an update). */
export const ENGINE_STOPPED_TURN = 'The engine stopped during this answer. Send your message again to go on.';

/**
 * Home, and a chat per project built from the same parts (D18.4): one session per project,
 * its own chapters and cards, a snapshot and tools scoped to it, usage under `project`.
 */
export function createHome(deps: HomeDeps) {
  const home = createChat(deps);
  const chats = new Map<string, Chat>();
  const builders = new Map<string, Chat>();

  /**
   * The dashboard builder's chat for one dashboard, or for a new one (null), in a project or in
   * Home (projectId null): its own chat, kept in the database, started on first use. Only the
   * builder in use keeps its agent session open; the others resume theirs when used again.
   */
  function builder(projectId: string | null, dashboardId: string | null = null): Chat {
    const key = builderScope(projectId, dashboardId);
    let chat = builders.get(key);
    if (!chat) {
      if (projectId) deps.core.projects.summary(projectId);
      const made = createChat({ ...deps, ...(projectId ? { projectId } : {}), builder: true, dashboardId });
      // The chat for a new dashboard becomes the chat of the dashboard it builds.
      chat = dashboardId
        ? made
        : {
            ...made,
            async confirm(input: z.input<typeof HomeConfirmInput>) {
              const row = await made.confirm(input);
              const built = row.result as { dashboardId?: unknown } | null;
              if (
                row.path === 'dashboardBuilder.build' &&
                row.status === 'done' &&
                typeof built?.dashboardId === 'string'
              )
                await adopt(projectId, built.dashboardId);
              return row;
            },
          };
      builders.set(key, chat);
    }
    for (const [k, other] of builders) if (k !== key) void other.release();
    return chat;
  }

  /** Hands the new-dashboard chat to the dashboard it built, so Change with AI goes on from it. */
  async function adopt(projectId: string | null, dashboardId: string) {
    const from = builderScope(projectId, null);
    const to = builderScope(projectId, dashboardId);
    const fresh = builders.get(from);
    await fresh?.idle();
    await fresh?.release();
    await builders.get(to)?.shutdown();
    fresh?.store.moveTo(to);
    builders.delete(from);
    builders.delete(to);
  }

  return {
    ...home,
    builder,
    /** A deleted dashboard's builder chat goes with it. */
    async forgetBuilder(projectId: string | null, dashboardId: string) {
      const chat = builder(projectId, dashboardId);
      await chat.clear();
      await chat.shutdown();
      builders.delete(builderScope(projectId, dashboardId));
    },
    /** The chat of a project, started on first use. */
    project(projectId: string): Chat {
      let chat = chats.get(projectId);
      if (!chat) {
        deps.core.projects.summary(projectId);
        chat = createChat({ ...deps, projectId });
        chats.set(projectId, chat);
      }
      return chat;
    },
    async shutdown() {
      await Promise.all([...chats.values(), ...builders.values()].map((c) => c.shutdown()));
      await home.shutdown();
    },
  };
}
export type HomeService = ReturnType<typeof createHome>;
export type ProjectChatService = Chat;
