import {
  asc,
  eq,
  heldMessages,
  sql,
  type Chapter,
  type Database,
  type Json,
  type Space,
  type SpaceStatus,
  type TranscriptEntry,
} from '@strukt/db';
import { STATUS_LINE_INSTRUCTIONS } from '../spaces/statusLine';
import {
  addUsage,
  costOf,
  mcpTool,
  NO_CALLS,
  routeModel,
  spaceWorkload,
  WORKLOAD_PROFILES,
  WORKLOADS,
  type CallHandle,
  type CallRecorder,
  type AgentEvent,
  type AgentStateFolders,
  type SkillsTarget,
  type AgentProvider,
  type AgentSession,
  type ContextUsage,
  type Effort,
  type ModelInfo,
  type ModelPrice,
  type ProviderRegistry,
  type PermitVerdict,
  type HostTool,
  type HostToolSet,
  type QuestionPrompt,
  type SessionOptions,
  type TokenUsage,
  type ToolCall,
  type ToolPermit,
  type WorkSize,
  type Workload,
} from '@strukt/providers';
import {
  agentPlaces,
  autonomyChangedNote,
  autonomyInstructions,
  CLAUDE_AGENT,
  experienceInstructions,
  explainSandboxPaths,
  newId,
  sandboxDeniedPaths,
  StruktError,
  whyNotIn,
  type AgentPlace,
  type AutonomyLevel,
} from '@strukt/shared';
import { homedir } from 'node:os';
import type { InboxService } from '../inbox';
import type { SettingsService } from '../settings';
import type { SpacesService } from '../spaces';
import type { AiStore } from './store';
import { SUBAGENT_TOOLS, subagentCap } from '../memory';
import { FILE_WRITE_TOOLS, resultFile, summarizeTool, toolFile } from './tools';
import { spaceAgentTools } from './agentSpaceTools';

/** For agents that don't take attribution settings: what co-authoring off means. */
export const NO_CO_AUTHOR =
  "Don't add a Co-Authored-By line or any AI credit to commit messages or PR descriptions.";

export interface AgentRuntimeOptions {
  /** How long a turn may stay open for background tasks. Default one hour. */
  backgroundLimitMs?: number;
  /** An idle session is closed after this long and resumed on the next message. Default 30 min. */
  idleCloseMs?: number;
  /** Notes problems that the user doesn't need to see. */
  onError?: (error: unknown, context: string) => void;
  /**
   * Extra options for every agent session of a space: the OS sandbox profile and the policy
   * guard. The daemon builds them with @strukt/policy, which core doesn't import (same layer).
   * `purpose` is `ask` for read-only questions about old chapters, `review` for Code Review's
   * read-only sessions in a PR checkout, and `review_tests` when you allowed those to run the
   * project's tests.
   */
  sessionSetup?: (space: SessionTarget, purpose: SessionPurpose, agent?: SessionAgent) => SessionExtras;
  /** More instructions for a space's working sessions: its workflow and phase (D10). */
  extraInstructions?: (space: Space) => string | undefined;
  /**
   * What holds a space's turns right now (D16): offline, or a usage limit on its provider.
   * While held, messages wait in the database and go by themselves once nothing holds them.
   */
  hold?: (
    spaceId: string,
    provider: string,
    /**
     * `offline` and `slot` leave those holds out. `peek` only looks: a free work slot isn't
     * taken for a turn that isn't starting.
     */
    skip?: { offline?: boolean; slot?: boolean; peek?: boolean },
  ) => TurnHold | null;
  /** A message was held because something holds the space's turns (a reached budget asks you). */
  onHeld?: (spaceId: string, hold: TurnHold) => void;
  /** The provider said a limit stopped the turn (D16.5). */
  onUsageLimit?: (
    spaceId: string,
    provider: string,
    limit: { limit: string; resetsAt?: number; message: string },
  ) => void;
  /**
   * A turn ended. Returning `carry_on` holds a message that picks the work up again once nothing
   * holds the space (a connection that dropped mid-turn).
   */
  onTurnEnd?: (
    spaceId: string,
    provider: string,
    result: { status: 'done' | 'interrupted' | 'error'; error?: string; limited: boolean },
  ) => 'carry_on' | void;
  /** Refuses a tool call, with why (low-bandwidth mode refuses web tools). */
  toolLimit?: (spaceId: string, call: ToolCall) => string | null;
  /** Put before a turn's text: what changed since the agent last heard (Travel mode). */
  turnNote?: (spaceId: string) => string | undefined;
  /** Strukt's own tools for a space's working sessions (proposing a message to another space). */
  hostTools?: (spaceId: string) => HostToolSet | undefined;
  /** You answered an approval card with Always allow: save its rule for the space's project. */
  allowForGood?: (spaceId: string, rule: string) => void;
  /** More environment for each new working session: the governor's tool thread limits (layer 2). */
  sessionEnv?: () => Record<string, string>;
  /**
   * The governor's layer 3: why one more sub-agent may not start now, given how many run across
   * every space, or null.
   */
  subagentLimit?: (running: number) => string | null;
  /** What Strukt knows about a space's work item, for automatic model choice. */
  workSize?: (spaceId: string) => WorkSize | null;
  /**
   * The governor's layer 6: memory is so short that work Strukt sends by itself (workflow steps,
   * carry-ons, answers to cards) waits instead of starting a turn. Returns the level, or null.
   * Your own messages always go.
   */
  memoryHold?: () => 'critical' | 'emergency' | null;
}

/** Why a space's turns wait. */
export type TurnHold =
  | { reason: 'offline' }
  /** Memory is short; Strukt's own next step waits until it recovers (layer 6). */
  | { reason: 'memory'; level: 'critical' | 'emergency' }
  | {
      reason: 'usage_limit';
      provider: string;
      limit: string;
      /** When the work goes again by itself. */
      until: number;
      resetsAt: number | null;
      /** Billed per use: a short wait, no question. */
      unlimited: boolean;
    }
  /**
   * Pace work by memory is off and every work slot is in use (ADR 0038). It goes by itself when
   * a slot frees, priority spaces first. `place` 1 is next.
   */
  | { reason: 'slot'; place: number; waiting: number }
  /** A monthly AI budget is reached and set to hold new turns; a card asks you. */
  | {
      reason: 'budget';
      scope: 'app' | 'project';
      projectId?: string;
      limitUsd: number;
      spentUsd: number;
    };

/** What Strukt sends to pick work up again after a limit or a dropped connection. */
export const CARRY_ON_TEXT = {
  limit: 'Strukt: the usage limit has reset. Carry on from where you stopped.',
  offline: 'Strukt: the connection dropped during the last turn. Carry on from where you stopped.',
} as const;

export type SessionPurpose = 'work' | 'ask' | 'review' | 'review_tests';

/** Where a session runs: a space, or (for Code Review) a PR checkout with the same fields. */
export type SessionTarget = Pick<Space, 'id' | 'projectId' | 'worktreePath' | 'branch' | 'base'>;

/** The agent a session runs on, for its sandbox: its state folder is protected there (D23.4). */
export interface SessionAgent {
  id: string;
  agentState?: AgentStateFolders;
  /** Where it reads skills (D23.5); left out, as Claude does. */
  skills?: SkillsTarget;
}

/** What `sessionSetup` adds to a session. */
export interface SessionExtras extends Partial<Pick<SessionOptions, 'sandbox' | 'mcpServers' | 'skills'>> {
  /**
   * The policy decision for one tool call (@strukt/policy's guard). With it, every call is
   * checked, and `ask` becomes an approval card in the Inbox.
   */
  guard?: (call: ToolCall) => PermitVerdict;
  /**
   * What the session's MCP servers offer, from their profiles: which tools only read and which
   * change things and ask first. Added to the session's instructions.
   */
  mcpInstructions?: string;
  /**
   * Code mode (ADR 0061): the `run_code` tool, made with the session's requirement. When the provider
   * runs host tools, it replaces `mcpServers` and `codeInstructions` replace `mcpInstructions`;
   * otherwise the session keeps its servers.
   */
  codeTools?: (ctx: { requirement?: ToolPermit; signal: AbortSignal }) => HostTool[];
  codeInstructions?: string;
}

/** What an agent says when it can't find the session it was asked to resume. */
const LOST_SESSION =
  /no (saved session|conversation found)|session[^.]* (not found|doesn't exist|does not exist)|conversation is gone/i;

/** The agent's error says the session it was asked to resume is gone. */
export const isLostSession = (error: string): boolean => LOST_SESSION.test(error);

/** The note a chapter gets when its saved session was gone and it started a new one. */
export const SESSION_LOST_NOTE =
  "The agent's saved session for this chapter is gone, so it started a new one. It doesn't remember the earlier turns.";

export interface WaitingMessage {
  id: string;
  text: string;
  at: number;
}

export type LiveStatus = 'idle' | 'working' | 'background';

/** What the AI panel shows besides the transcript. */
export interface LiveState {
  status: LiveStatus;
  turnId: string | null;
  startedAt: number | null;
  /** Text the agent is writing right now, before it is final. */
  partial: string;
  /** The last step, for the working row ("Run pnpm test"). */
  activity: string | null;
  steps: number;
  /** Messages waiting for the turn to end, or for the connection or a limit (`hold`). */
  waiting: WaitingMessage[];
  /** What holds the next turn, when something does. */
  hold: TurnHold | null;
  provider: string;
  model: string;
  effort: string | null;
  context: { used: number; window: number; percent: number };
  /** The context is past the `ai.suggestChapterAt` setting. */
  suggestNewChapter: boolean;
  /** Compact runs when the current turn ends. */
  compactPending: boolean;
  /** Whether the session process is running. */
  sessionOpen: boolean;
  /**
   * The message the agent suggests you send next (D22.4), between turns and while the
   * `ai.promptSuggestions` setting is on. A click puts it in the box; it never sends by itself.
   */
  suggestion: string | null;
  /** You took the session over in a terminal (D5.7); Strukt sends nothing until you hand it back. */
  takenOver: boolean;
  capabilities: {
    sendNow: boolean;
    compact: boolean;
    fork: boolean;
    effort: boolean;
    /** The provider can open the session in a terminal. */
    takeOver: boolean;
    /** Editing an earlier message continues from it (D22.1). */
    rollback: boolean;
  };
}

/** What a rollback mark (D22.1) holds: the entries it folds and the turns they were. */
export interface RollbackMark {
  /** The first and last transcript entry of the earlier attempt. */
  from: number;
  to: number;
  turns: string[];
  /** Files those turns wrote (up to 50), and how many in all. */
  files: string[];
  fileCount: number;
}

/** The rollback mark an entry carries, when it is one. */
export function rollbackOf(entry: Pick<TranscriptEntry, 'data'>): RollbackMark | null {
  const r = entry.data.rollback as Partial<RollbackMark> | undefined;
  if (!r || typeof r.from !== 'number' || typeof r.to !== 'number' || !Array.isArray(r.turns)) return null;
  return {
    from: r.from,
    to: r.to,
    turns: r.turns.map(String),
    files: Array.isArray(r.files) ? r.files.map(String) : [],
    fileCount: typeof r.fileCount === 'number' ? r.fileCount : 0,
  };
}

interface LiveTurn {
  id: string;
  startedAt: number;
  partial: string;
  activity: string | null;
  steps: number;
  usage: Record<string, TokenUsage>;
  providerCost: number | undefined;
  background: boolean;
  prevStatus: SpaceStatus;
  /** The turn's first message reached the agent (after the files were saved). */
  sent: boolean;
  /** Send now messages that came before that; they follow it. */
  held: { text: string; id: string }[];
  /** A usage limit stopped it. */
  limited: boolean;
  /** What the turn was sent, to send again in a new session when the saved one is gone. */
  messages: { id: string; text: string }[];
  /** Sent again after the saved session was gone: it isn't retried a second time. */
  retried: boolean;
  /** The agent's errors in this turn. */
  errors: string[];
  /** The turn as a tracked call, and its tool calls still running, by tool use id. */
  call: CallHandle;
  tools: Map<string, CallHandle>;
}

interface Live {
  spaceId: string;
  chapterId: string;
  cwd: string;
  provider: AgentProvider;
  session: AgentSession;
  model: string;
  effort: Effort | undefined;
  turn: LiveTurn | null;
  waiting: WaitingMessage[];
  background: number;
  compactPending: boolean;
  closed: boolean;
  context: ContextUsage;
  backgroundTimer?: ReturnType<typeof setTimeout>;
  idleTimer?: ReturnType<typeof setTimeout>;
  /** The session runs under the OS sandbox: blocked paths get a line in the timeline. */
  sandboxed: boolean;
  /** Paths the sandbox blocked that the timeline already explained in this session. */
  denied: Set<string>;
  /** Aborted when the session ends. */
  ended?: AbortController;
  /** The provider's id for the session, once it said (a fork gets a new one). */
  sessionId: string | null;
  /** The MCP servers the session started with, by id (refreshMcpServers). */
  mcpServers: string[];
  /** The saved session this one resumed, until the agent confirms it: a failure before that means it is gone. */
  resumed: string | null;
  /** The next message the agent suggested after its last turn (D22.4). */
  suggestion: string | null;
  /** The approval level the agent was last told (ADR 0058): a change is said with the next turn. */
  level?: AutonomyLevel;
}

/**
 * Saves the space's files before and after each turn, so the AI's own changes can be told
 * from yours (D5.5). `before` finishes before the agent gets the message.
 */
export interface TurnSnapshots {
  take(spaceId: string, cwd: string, turnId: string, side: 'before' | 'after'): Promise<void>;
}

export interface RuntimeDeps {
  database: Database;
  store: AiStore;
  spaces: SpacesService;
  settings: SettingsService;
  registry: ProviderRegistry;
  snapshots?: TurnSnapshots;
  /** Where approval and question cards go. */
  inbox?: InboxService;
  /** Where turns and tool calls are recorded for Activity. */
  calls?: CallRecorder;
}

const toJson = (value: unknown): Json | undefined => {
  try {
    const text = JSON.stringify(value);
    return text && text.length <= 4000 ? (JSON.parse(text) as Json) : undefined;
  } catch {
    return undefined;
  }
};

/** How long a provider's model list is kept before it is asked again. */
export const MODEL_CACHE_MS = 10 * 60_000;

const percent = (c: ContextUsage) =>
  c.window > 0 ? Math.min(100, Math.round((c.used / c.window) * 100)) : 0;

/** The instructions a chapter's session starts with: the handover, when it has one. */
export function chapterInstructions(chapter: Pick<Chapter, 'handover' | 'seq'>): string | undefined {
  if (!chapter.handover?.trim()) return undefined;
  return [
    `This is chapter ${chapter.seq} of the work in this space. An earlier session did the work so far;`,
    'its handover below says where things stand. Treat it as your own notes, check files before',
    'relying on details, and carry on from there.',
    '',
    '<handover>',
    chapter.handover.trim(),
    '</handover>',
  ].join('\n');
}

/**
 * Runs AI sessions inside the daemon, one per space, so a turn keeps going when the app quits
 * and the panel catches up from the transcript when it comes back.
 */
export function createAgentRuntime(deps: RuntimeDeps, options: AgentRuntimeOptions = {}) {
  const { store, spaces, settings, registry } = deps;
  const calls = deps.calls ?? NO_CALLS;
  const backgroundLimitMs = options.backgroundLimitMs ?? 60 * 60_000;
  const idleCloseMs = options.idleCloseMs ?? 30 * 60_000;
  const onError = options.onError ?? (() => {});
  const lives = new Map<string, Live>();
  const starting = new Map<string, Promise<Live>>();
  /** Each provider's models, asked again after a while: which ones a key can use can change. */
  const modelCache = new Map<string, { models: ModelInfo[]; at: number }>();
  /** Each provider's own slash commands, from its last session start. */
  const providerCommands = new Map<string, string[]>();
  /** Spaces whose session you took over in a terminal. */
  const takenOver = new Set<string>();
  /** Sub-agents running now across every space: the space of each, by tool call id (layer 3). */
  const subagents = new Map<string, string>();
  const runningIn = (spaceId: string) => [...subagents.values()].filter((s) => s === spaceId).length;
  /** A stopped turn or an ended session sends no result for its sub-agents: let them go. */
  const releaseSubagents = (spaceId: string) => {
    for (const [id, s] of subagents) if (s === spaceId) subagents.delete(id);
  };
  const memoryHold = () => {
    try {
      return options.memoryHold?.() ?? null;
    } catch {
      return null;
    }
  };

  store.interruptStaleTurns();

  /** The agent and its state folder, from its manifest. */
  const agentOf = (provider: AgentProvider): SessionAgent => {
    const m = registry.manifest('agent', provider.id);
    return {
      id: provider.id,
      ...(m?.agentState ? { agentState: m.agentState } : {}),
      ...(m?.skills ? { skills: m.skills } : {}),
    };
  };

  /** Providers already reported as running without the OS sandbox. */
  const unsandboxed = new Set<string>();

  /** The sandbox and guard for a session; a provider that can't sandbox runs without it. */
  function sessionExtras(
    space: SessionTarget,
    provider: AgentProvider,
    purpose: SessionPurpose,
  ): Partial<Pick<SessionOptions, 'sandbox' | 'toolPermit' | 'mcpServers' | 'skills'>> & {
    mcpInstructions?: string;
    codeTools?: SessionExtras['codeTools'];
  } {
    const { guard, codeInstructions, ...extras }: SessionExtras & { toolPermit?: ToolPermit } =
      options.sessionSetup?.(space, purpose, agentOf(provider)) ?? {};
    // Code mode needs the provider to run Strukt's tools; without that, the servers stay.
    if (extras.codeTools && provider.capabilities.hostTools) {
      delete extras.mcpServers;
      if (codeInstructions !== undefined) extras.mcpInstructions = codeInstructions;
    } else delete extras.codeTools;
    // Providers without MCP or skills support run without them; nothing else changes.
    if (extras.mcpServers && !provider.capabilities.mcp) {
      delete extras.mcpServers;
      delete extras.mcpInstructions;
    }
    if (extras.skills && !provider.capabilities.skills) delete extras.skills;
    if (guard || options.toolLimit || options.subagentLimit) {
      if (!provider.capabilities.preToolHook && !provider.capabilities.permissionCallback) {
        if (guard)
          onError(
            new Error(`${provider.displayName} has no tool hook, so the guard can't check its calls`),
            'guard',
          );
      } else {
        const g = guard ?? (() => ({ decision: 'allow' as const }));
        extras.toolPermit =
          purpose === 'review' || purpose === 'review_tests'
            ? noAskRequirement(g)
            : toolPermitFor(space.id, g);
      }
    }
    if (extras.sandbox && !provider.capabilities.sandbox) {
      // Said once per provider: every session of it runs the same way.
      if (!unsandboxed.has(provider.id)) {
        unsandboxed.add(provider.id);
        onError(new Error(`${provider.displayName} can't run under the OS sandbox`), 'sandbox');
      }
      const { sandbox: _drop, ...rest } = extras;
      return rest;
    }
    return extras;
  }

  /**
   * Code Review sessions have no space to ask in: what the guard would ask about is refused,
   * and the agent's own questions go unanswered.
   */
  function noAskRequirement(guard: (call: ToolCall) => PermitVerdict): ToolPermit {
    return {
      check(call) {
        try {
          const v = guard(call);
          return v.decision === 'ask'
            ? { decision: 'deny', reason: `Not in a review session. ${v.reason}`.trim() }
            : v;
        } catch {
          return { decision: 'deny', reason: 'Strukt could not check this tool call.' };
        }
      },
      approve: async () => ({ allow: false, message: 'Review sessions only read.' }),
      ask: async () => null,
    };
  }

  /** Approval and question cards for one space's agent, through the Inbox. */
  function toolPermitFor(spaceId: string, guard: (call: ToolCall) => PermitVerdict): ToolPermit {
    const inbox = deps.inbox;
    /** What each asked call's card may offer to allow for good, by call id. */
    const offers = new Map<string, string>();
    return {
      check(call) {
        try {
          const limited = options.toolLimit?.(spaceId, call);
          if (limited) return { decision: 'deny', reason: limited };
          if (SUBAGENT_TOOLS.has(call.tool)) {
            const no =
              subagentCap(settings.get({ spaceId })['ai.subAgents'], runningIn(spaceId)) ??
              options.subagentLimit?.(subagents.size);
            if (no) return { decision: 'deny', reason: no };
          }
          const verdict = guard(call);
          if (verdict.decision !== 'deny' && SUBAGENT_TOOLS.has(call.tool)) subagents.set(call.id, spaceId);
          if (verdict.decision === 'ask' && verdict.alwaysAllow && options.allowForGood)
            offers.set(call.id, verdict.alwaysAllow);
          return verdict;
        } catch {
          return { decision: 'deny', reason: 'Strukt could not check this tool call.' };
        }
      },
      async approve(call, reason, signal) {
        if (!inbox) return { allow: false, message: 'Not allowed: there is nowhere to ask you.' };
        const offer = offers.get(call.id);
        offers.delete(call.id);
        const card = inbox.add({
          kind: 'approval',
          spaceId,
          title: approvalTitle(call),
          body: reason,
          detail: approvalDetail(call),
          ...(offer ? { alwaysAllow: offer } : {}),
          blocking: true,
        });
        const answer = await inbox.wait(card.id, signal);
        if (answer?.allow && answer.always && offer) {
          try {
            options.allowForGood?.(spaceId, offer);
          } catch (e) {
            onError(e, 'saving an always-allow rule');
          }
        }
        return answer?.allow
          ? { allow: true }
          : { allow: false, ...(answer?.text ? { message: answer.text } : {}) };
      },
      async ask(questions: QuestionPrompt[], signal) {
        if (!inbox) return null;
        const cards = questions.map((q) => {
          // Decide for me takes the option the agent marked as recommended.
          const recommended =
            q.multiSelect || q.external
              ? -1
              : q.options.findIndex(
                  (o) => RECOMMENDED.test(o.label) || RECOMMENDED.test(o.description ?? ''),
                );
          return {
            q,
            card: inbox.add({
              kind: 'question',
              spaceId,
              title: q.question,
              ...(q.detail ? { body: q.detail } : {}),
              options: q.options,
              blocking: true,
              ...(recommended >= 0 ? { recommended } : {}),
            }),
          };
        });
        const answers: Record<string, string> = {};
        for (const { q, card } of cards) {
          const a = await inbox.wait(card.id, signal);
          if (!a) return null;
          answers[q.question] = a.text ?? q.options[a.choice ?? -1]?.label ?? '';
        }
        return answers;
      },
    };
  }

  /**
   * A space session's host tools. An agent without questions, approvals, phases or to-dos of its
   * own (`capabilities.spaceTools`) also gets Strukt's space tools (D7.4, D23.1); it runs them over
   * its session's MCP endpoint, where a refused token is recorded as an event.
   */
  function hostToolsFor(
    spaceId: string,
    provider: AgentProvider,
    requirement: ToolPermit | undefined,
    signal: AbortSignal,
    extra: readonly HostTool[] = [],
  ): Pick<SessionOptions, 'hostTools'> {
    if (!provider.capabilities.hostTools) return {};
    const base = options.hostTools?.(spaceId);
    const set: HostToolSet | undefined =
      extra.length || base
        ? { ...(base ?? {}), server: base?.server ?? 'strukt', tools: [...(base?.tools ?? []), ...extra] }
        : undefined;
    if (!provider.capabilities.spaceTools) return set?.tools.length ? { hostTools: set } : {};
    const own = spaceAgentTools({
      spaceId,
      requirement: requirement ?? toolPermitFor(spaceId, () => ({ decision: 'allow' })),
      ...(deps.inbox ? { inbox: deps.inbox } : {}),
      phase: (phase) => {
        const live = lives.get(spaceId);
        if (live) entry(live, 'system', `Phase: ${phase}`, { phase });
      },
      memoryHold,
      signal,
    });
    return {
      hostTools: {
        server: set?.server ?? 'strukt',
        tools: [...(set?.tools ?? []), ...own],
        onRejected: (r) =>
          void deps.database.events.append({
            type: 'ai.host_tools_rejected',
            subjectType: 'space',
            subjectId: spaceId,
            data: { reason: r.reason, provider: provider.id },
          }),
      },
    };
  }

  /**
   * The provider a session runs on: the one asked for, or the default. An experimental provider
   * runs only where it is safe (ADR 0034): a space needs its sandbox and a way to ask before every
   * tool, Home its tools and a way to ask, a read-only review one of the two. Elsewhere the
   * default (Claude) runs instead.
   */
  function providerFor(id: string | null | undefined, place: AgentPlace = 'space'): AgentProvider {
    const safeHere = (p: AgentProvider) =>
      !registry.experimental('agent', p.id) || agentPlaces(p.capabilities)[place];
    const found = (id ? registry.find('agent', id) : undefined) ?? registry.get('agent');
    if (safeHere(found)) return found;
    // The default may be an experimental agent you chose (ADR 0034, amended): where it can't run,
    // Claude runs instead.
    const claude = registry.find('agent', CLAUDE_AGENT);
    if (claude) return claude;
    throw new StruktError(
      'UNAVAILABLE',
      `${found.displayName}: ${whyNotIn(found.capabilities, place) ?? 'It can’t run here.'} Connect Claude to run here.`,
    );
  }

  // Held messages (D16): waiting for the connection or a usage limit, kept across restarts.

  const { db } = deps.database;
  /** The provider a space's next turn goes to. */
  const providerIdOf = (spaceId: string): string =>
    lives.get(spaceId)?.provider.id ??
    store.openChapter(spaceId)?.agentProvider ??
    settings.get({ spaceId })['ai.provider'];
  /** Spaces whose next held turn you sent anyway while offline (Send anyway). */
  const sendAnyway = new Set<string>();
  /** Spaces whose next held turn you sent now past the work slots (Send now, ADR 0038). */
  const pastSlots = new Set<string>();
  const holdOf = (spaceId: string, extra?: { slot?: boolean; peek?: boolean }): TurnHold | null => {
    if (!options.hold) return null;
    const skip = {
      ...(sendAnyway.has(spaceId) ? { offline: true } : {}),
      ...(pastSlots.has(spaceId) || extra?.slot ? { slot: true } : {}),
      ...(extra?.peek ? { peek: true } : {}),
    };
    try {
      return options.hold(spaceId, providerIdOf(spaceId), Object.keys(skip).length ? skip : undefined);
    } catch (error) {
      onError(error, 'checking what holds a turn');
      return null;
    }
  };
  const heldOf = (spaceId: string) =>
    db
      .select()
      .from(heldMessages)
      .where(eq(heldMessages.spaceId, spaceId))
      // In the order they were written, even within one millisecond.
      .orderBy(asc(heldMessages.createdAt), sql`rowid`)
      .all();
  const heldSpaces = () => [
    ...new Set(
      db
        .select({ spaceId: heldMessages.spaceId })
        .from(heldMessages)
        .all()
        .map((r) => r.spaceId),
    ),
  ];
  /**
   * Spaces with held messages in the order they get their turn: priority spaces first, then the
   * one waiting longest (ADR 0038).
   */
  function heldInLine(): string[] {
    const firstAt = new Map<string, number>();
    for (const r of db
      .select({ spaceId: heldMessages.spaceId, at: heldMessages.createdAt })
      .from(heldMessages)
      .all())
      firstAt.set(r.spaceId, Math.min(r.at, firstAt.get(r.spaceId) ?? Infinity));
    const priority = (id: string) => {
      try {
        return spaces.get(id).priority ? 1 : 0;
      } catch {
        return 0;
      }
    };
    return [...firstAt.keys()].sort(
      (a, b) => priority(b) - priority(a) || firstAt.get(a)! - firstAt.get(b)! || a.localeCompare(b),
    );
  }
  function holdMessage(spaceId: string, text: string, fromStrukt = false): WaitingMessage {
    const row = db
      .insert(heldMessages)
      .values({ id: newId('msg'), spaceId, text, fromStrukt, createdAt: Date.now() })
      .returning()
      .get();
    return { id: row.id, text: row.text, at: row.createdAt };
  }
  /** Strukt's own carry-on, once per space: a second one would only repeat it. */
  function holdCarryOn(spaceId: string, text: string) {
    if (heldOf(spaceId).some((m) => m.fromStrukt)) return;
    holdMessage(spaceId, text, true);
  }
  const takeHeld = (spaceId: string) => {
    const rows = heldOf(spaceId);
    if (rows.length) db.delete(heldMessages).where(eq(heldMessages.spaceId, spaceId)).run();
    return rows.map((r) => ({ id: r.id, text: r.text, at: r.createdAt }));
  };

  async function modelsOf(provider: AgentProvider): Promise<ModelInfo[]> {
    const known = modelCache.get(provider.id);
    if (known && Date.now() - known.at < MODEL_CACHE_MS) return known.models;
    const models = await provider.models();
    modelCache.set(provider.id, { models, at: Date.now() });
    return models;
  }

  function cachedModels(provider: AgentProvider): ModelInfo[] {
    return modelCache.get(provider.id)?.models ?? [];
  }

  function prices(provider: AgentProvider): Record<string, ModelPrice | undefined> {
    return Object.fromEntries(cachedModels(provider).map((m) => [m.id, m.price]));
  }

  /**
   * The model and effort a space's next session uses. A model you picked wins: on its chapter,
   * for the space, or in Settings. Where none is picked and automatic choice is on, the route for
   * the space's kind of work (ADR 0039); off, the provider's default.
   */
  function choice(spaceId: string, chapter: Chapter | undefined, provider: AgentProvider) {
    const space = spaces.get(spaceId);
    const s = settings.get({ spaceId });
    const models = cachedModels(provider);
    const picked = chapter?.model || space.model || s['ai.model'];
    const pickedEffort = (chapter?.effort ??
      space.effort ??
      (s['ai.effort'] === 'default' ? null : s['ai.effort'])) as Effort | null;
    const workload = spaceWorkload(options.workSize?.(spaceId));
    if (s['ai.autoModel'] && !picked) {
      const route = routeModel(workload, models);
      if (route) return { model: route.model, effort: pickedEffort ?? route.effort, space };
    }
    const fallback = models.find((m) => m.default)?.id ?? models[0]?.id ?? '';
    const large =
      !s['ai.autoModel'] && workload === 'space_large' && s['ai.effortLarge'] !== 'default'
        ? s['ai.effortLarge']
        : null;
    const effort = (chapter?.effort ?? space.effort ?? large ?? pickedEffort) as Effort | null;
    return { model: picked || fallback, effort: effort ?? undefined, space };
  }

  /** Sub-agents for a session: how many at once, and the model of those that only search and read. */
  function subagentsFor(
    scope: { spaceId?: string; projectId?: string },
    provider: AgentProvider,
  ): SessionOptions['subagents'] {
    if (!provider.capabilities.subagents) return undefined;
    const s = settings.get(scope);
    const explore = s['ai.autoModel'] ? routeModel('subagent', cachedModels(provider)) : null;
    return {
      max: s['ai.subAgents'],
      ...(explore
        ? { explore: { model: explore.model, ...(explore.effort ? { effort: explore.effort } : {}) } }
        : {}),
    };
  }

  function ensureChapter(spaceId: string, provider: AgentProvider): Chapter {
    const open = store.openChapter(spaceId);
    if (open) return open;
    const { model, effort, space } = choice(spaceId, undefined, provider);
    return store.createChapter({
      spaceId,
      title: space.title,
      provider: provider.id,
      model,
      effort: effort ?? null,
    });
  }

  function ensureLive(spaceId: string): Promise<Live> {
    if (takenOver.has(spaceId))
      return Promise.reject(
        new StruktError(
          'CONFLICT',
          'You took this session over in a terminal. Hand it back to carry on here.',
        ),
      );
    const existing = lives.get(spaceId);
    if (existing && !existing.closed) return Promise.resolve(existing);
    const pending = starting.get(spaceId);
    if (pending) return pending;
    const promise = (async () => {
      const space = spaces.get(spaceId);
      if (!space.worktreePath)
        throw new StruktError(
          'CONFLICT',
          'This space has no folder yet. Wait for setup to finish, then send again.',
        );
      const open = store.openChapter(spaceId);
      const provider = providerFor(open?.agentProvider ?? settings.get({ spaceId })['ai.provider']);
      await modelsOf(provider);
      const chapter = ensureChapter(spaceId, provider);
      const { model, effort } = choice(spaceId, chapter, provider);
      const { mcpInstructions, codeTools, ...extras } = sessionExtras(space, provider, 'work');
      // Aborted when the session ends: host tools waiting on a card stop waiting.
      const ended = new AbortController();
      // After an edit (D22.1) the session continues from the turn before it, as a fork.
      const resumeAt =
        chapter.agentSessionId && chapter.resumeAt && provider.capabilities.rollback
          ? chapter.resumeAt
          : null;
      const suggest =
        settings.get({ spaceId })['ai.promptSuggestions'] && provider.capabilities.promptSuggestions;
      const coAuthor = settings.get({ spaceId })['ai.coAuthor'] === true;
      const instructions = [
        chapterInstructions(chapter),
        options.extraInstructions?.(space),
        // What runs without asking at the space's approval level, so the agent plans for it.
        autonomyInstructions(space.autonomy),
        // How the person builds (Vibe coder explains in plain words) and how complex the code may be.
        experienceInstructions(
          settings.get({ spaceId })['experience.mode'],
          settings.get({ spaceId })['experience.complexity'],
        ),
        mcpInstructions,
        // The space's status line (D34.2): agents with Strukt's tools keep it current.
        provider.capabilities.hostTools ? STATUS_LINE_INSTRUCTIONS : '',
        // An agent that can't be told in its settings is told here (the project's `ai.coAuthor`).
        coAuthor || provider.capabilities.attribution ? '' : NO_CO_AUTHOR,
      ]
        .filter(Boolean)
        .join('\n\n');
      const session = provider.startSession({
        cwd: space.worktreePath,
        model,
        ...(effort ? { effort } : {}),
        ...(chapter.agentSessionId ? { resume: chapter.agentSessionId } : {}),
        ...(resumeAt ? { fork: true, resumeAt } : {}),
        ...(chapter.agentSessionId && chapter.usageMark ? { usageBaseline: chapter.usageMark } : {}),
        ...(instructions ? { instructions } : {}),
        ...(suggest ? { promptSuggestions: true } : {}),
        coAuthor,
        env: { ...options.sessionEnv?.(), STRUKT_SPACE_ID: spaceId },
        ...extras,
        ...hostToolsFor(
          spaceId,
          provider,
          extras.toolPermit,
          ended.signal,
          codeTools?.({
            ...(extras.toolPermit ? { requirement: extras.toolPermit } : {}),
            signal: ended.signal,
          }) ?? [],
        ),
        ...(subagentsFor({ spaceId }, provider) ? { subagents: subagentsFor({ spaceId }, provider)! } : {}),
      });
      const window =
        chapter.contextWindow || cachedModels(provider).find((m) => m.id === model)?.contextWindow || 0;
      const live: Live = {
        spaceId,
        chapterId: chapter.id,
        cwd: space.worktreePath,
        provider,
        session,
        model,
        effort,
        turn: null,
        waiting: [],
        background: 0,
        compactPending: false,
        closed: false,
        context: { used: chapter.contextUsed, window },
        sandboxed: Boolean(extras.sandbox),
        denied: new Set(),
        ended,
        sessionId: null,
        mcpServers: Object.keys(extras.mcpServers ?? {}),
        resumed: chapter.agentSessionId && !resumeAt ? chapter.agentSessionId : null,
        suggestion: null,
        level: space.autonomy,
      };
      lives.set(spaceId, live);
      void pump(live);
      if (chapter.agentSessionId) saveTokensOnResume(live, chapter);
      return live;
    })();
    starting.set(spaceId, promise);
    return promise.finally(() => starting.delete(spaceId));
  }

  /** With Save tokens on, a large resumed session is compacted before it continues. */
  function saveTokensOnResume(live: Live, chapter: Chapter) {
    const s = settings.get({ spaceId: live.spaceId });
    if (!s['ai.saveTokens'] || !live.provider.capabilities.compact) return;
    const last = store.lastTurn(chapter.id);
    const idleHour = last?.endedAt ? Date.now() - last.endedAt > 60 * 60_000 : false;
    const threshold = idleHour ? s['ai.compactAt'] / 2 : s['ai.compactAt'];
    if (chapter.contextUsed <= threshold) return;
    store.append({
      spaceId: live.spaceId,
      chapterId: live.chapterId,
      kind: 'system',
      text: 'Compacting the resumed session to save tokens.',
    });
    void live.session.compact().catch((e) => onError(e, 'compact on resume'));
  }

  /** A line in the timeline when a tool's output shows the sandbox blocked a path, once per path. */
  function noteSandboxDenial(live: Live, output: string) {
    const fresh = sandboxDeniedPaths(output).filter((p) => !live.denied.has(p));
    if (!fresh.length) return;
    for (const p of fresh) live.denied.add(p);
    const text = explainSandboxPaths(fresh, homedir());
    if (text) entry(live, 'system', text, { sandboxDenied: fresh });
  }

  function entry(live: Live, kind: TranscriptEntry['kind'], text: string, data?: Record<string, Json>) {
    return store.append({
      spaceId: live.spaceId,
      chapterId: live.chapterId,
      turnId: live.turn?.id ?? null,
      kind,
      text,
      ...(data ? { data } : {}),
    });
  }

  async function pump(live: Live) {
    try {
      for await (const event of live.session.events) {
        try {
          handle(live, event);
        } catch (error) {
          onError(error, `handling ${event.type}`);
        }
      }
    } catch (error) {
      onError(error, 'reading agent events');
    }
    live.closed = true;
    live.ended?.abort();
    if (live.turn) endTurn(live, 'error', 'The agent stopped before the turn ended.');
    clearTimeout(live.idleTimer);
    clearTimeout(live.backgroundTimer);
    releaseSubagents(live.spaceId);
    if (lives.get(live.spaceId) === live) lives.delete(live.spaceId);
  }

  function handle(live: Live, event: AgentEvent) {
    const turn = live.turn;
    switch (event.type) {
      case 'session':
        // A fork from an edit (D22.1) has started: its own id from now on.
        live.sessionId = event.sessionId;
        live.resumed = null;
        store.updateChapter(live.chapterId, { agentSessionId: event.sessionId, resumeAt: null });
        if (event.commands) providerCommands.set(live.provider.id, event.commands);
        return;
      case 'delta':
        if (turn) {
          turn.partial += event.text;
          turn.call.firstByte();
        }
        return;
      case 'text':
        if (turn) {
          turn.partial = '';
          turn.call.firstByte();
        }
        entry(live, 'assistant', event.text);
        return;
      case 'reasoning':
        if (turn) turn.call.firstByte();
        entry(live, 'reasoning', event.text, event.parentId ? { parentId: event.parentId } : undefined);
        return;
      case 'tool_use': {
        const summary = summarizeTool(event.name, event.input, live.cwd);
        const file = toolFile(event.input, live.cwd);
        const input = toJson(event.input);
        entry(live, 'tool_use', summary, {
          id: event.id,
          name: event.name,
          ...(file ? { file } : {}),
          ...(file && FILE_WRITE_TOOLS.has(event.name) ? { writes: true } : {}),
          ...(input !== undefined ? { input } : {}),
          // A subagent's call nests under the call that started it.
          ...(event.parentId ? { parentId: event.parentId } : {}),
          ...(event.diff ? { diff: toJson(event.diff)! } : {}),
        });
        if (turn) {
          turn.activity = summary;
          turn.steps++;
          const mcp = mcpTool(event.name);
          turn.tools.get(event.id)?.end({ outcome: 'interrupted' });
          turn.tools.set(
            event.id,
            calls.start({
              kind: mcp ? 'mcp' : 'tool',
              service: mcp ? `mcp:${mcp.server}` : live.provider.id,
              name: mcp ? mcp.tool : summary,
              spaceId: live.spaceId,
              turnId: turn.id,
            }),
          );
        }
        return;
      }
      case 'tool_result':
        subagents.delete(event.toolUseId);
        if (turn) {
          turn.tools.get(event.toolUseId)?.end({
            outcome: event.ok ? 'ok' : 'error',
            ...(event.ok ? {} : { error: event.output.slice(0, 500) }),
          });
          turn.tools.delete(event.toolUseId);
        }
        {
          // A result that is one file of the space (an MCP tool's report) opens in the editor.
          const file = event.ok ? resultFile(event.output, live.cwd) : undefined;
          entry(live, 'tool_result', event.output.slice(0, 2000), {
            toolUseId: event.toolUseId,
            ok: event.ok,
            ...(file ? { file } : {}),
            ...(event.parentId ? { parentId: event.parentId } : {}),
          });
        }
        if (live.sandboxed) noteSandboxDenial(live, event.output);
        return;
      case 'ask': {
        entry(live, 'ask', event.question, { id: event.id, options: event.options as unknown as Json });
        // Questions in a running turn wait for it to end, then arrive together.
        const recommended = event.options.findIndex(
          (o) => RECOMMENDED.test(o.label) || RECOMMENDED.test(o.description ?? ''),
        );
        deps.inbox?.add({
          kind: 'question',
          spaceId: live.spaceId,
          title: event.question,
          options: event.options,
          ...(recommended >= 0 ? { recommended } : {}),
          hold: Boolean(turn),
          ref: event.id,
        });
        return;
      }
      case 'phase':
        entry(live, 'system', `Phase: ${event.phase}`, { phase: event.phase });
        return;
      case 'notice':
        entry(live, 'system', event.message, { notice: true });
        return;
      case 'compact': {
        entry(live, 'compact', 'Context compacted.', {
          trigger: event.trigger,
          before: event.before,
          ...(event.after !== undefined ? { after: event.after } : {}),
        });
        live.compactPending = false;
        if (event.after !== undefined) {
          live.context = { ...live.context, used: event.after };
          store.updateChapter(live.chapterId, { contextUsed: event.after });
        }
        void refreshContext(live);
        return;
      }
      case 'background':
        live.background = event.running;
        if (turn?.background && event.running === 0) endTurn(live, 'done');
        return;
      case 'error':
        // The code keys the fix the timeline offers (Connect Claude for `auth`).
        entry(live, 'error', event.message, event.code ? { code: event.code } : undefined);
        if (turn) turn.errors.push(event.message);
        return;
      case 'usage_limit':
        entry(live, 'error', event.message || `The ${event.limit} is used up.`, {
          code: event.limit === 'spending limit' ? 'billing' : 'rate_limit',
        });
        if (turn) turn.limited = true;
        options.onUsageLimit?.(live.spaceId, live.provider.id, {
          limit: event.limit,
          message: event.message,
          ...(event.resetsAt ? { resetsAt: event.resetsAt } : {}),
        });
        return;
      case 'rate_limit':
        calls.rateLimit?.({
          service: live.provider.id,
          model: live.model,
          limit: event.limit,
          used: event.used,
          source: `${live.provider.displayName} session`,
          at: Date.now(),
          ...(event.resetsAt ? { resetsAt: event.resetsAt } : {}),
        });
        return;
      case 'suggestion':
        // It comes after the turn's result. A turn that started since makes it stale.
        if (!turn) live.suggestion = event.text;
        return;
      case 'result': {
        if (event.totals) store.updateChapter(live.chapterId, { usageMark: event.totals });
        // Where an edit of the next message continues from (D22.1).
        if (turn && event.resumeAt && live.sessionId)
          store.setResumePoint(turn.id, {
            sessionId: live.sessionId,
            at: event.resumeAt,
            ...(event.totals ? { totals: event.totals } : {}),
          });
        void readAccountWindows(live.provider);
        if (!turn) return;
        turn.usage = addUsage(turn.usage, event.usage);
        if (event.costUsd !== undefined) turn.providerCost = (turn.providerCost ?? 0) + event.costUsd;
        if (event.ok && live.background > 0 && !turn.background) {
          turn.background = true;
          store.setTurnStatus(turn.id, 'background');
          live.backgroundTimer = setTimeout(() => {
            if (live.turn === turn) endTurn(live, 'done');
          }, backgroundLimitMs);
          live.backgroundTimer.unref?.();
          return;
        }
        if (turn.background) return;
        const status = event.ok ? 'done' : event.reason === 'interrupted' ? 'interrupted' : 'error';
        endTurn(
          live,
          status,
          event.ok ? undefined : (event.errors?.join(' ') ?? event.reason.replace(/_/g, ' ')),
        );
        return;
      }
    }
  }

  /**
   * After a turn on a plan with usage limits, the account (its plan and every usage window)
   * for the usage report, and the window closest to running out as a rate-limit reading. The
   * provider answers from a short cache.
   */
  async function readAccountWindows(provider: AgentProvider) {
    if (!provider.account || !calls.rateLimit || provider.plan?.().limited === false) return;
    try {
      const account = await provider.account();
      if (account) calls.account?.(provider.id, account);
      const windows = account?.windows ?? [];
      const tightest = windows.reduce<(typeof windows)[number] | null>(
        (best, w) => (!best || w.used > best.used ? w : best),
        null,
      );
      if (!tightest) return;
      calls.rateLimit({
        service: provider.id,
        limit: tightest.limit,
        used: tightest.used,
        source: `${provider.displayName} account`,
        at: Date.now(),
        ...(tightest.resetsAt ? { resetsAt: tightest.resetsAt } : {}),
      });
    } catch (error) {
      onError(error, 'reading the account');
    }
  }

  async function refreshContext(live: Live) {
    if (!live.provider.capabilities.contextUsage || live.closed) return;
    try {
      const usage = await live.session.contextUsage();
      live.context = usage;
      store.updateChapter(live.chapterId, { contextUsed: usage.used, contextWindow: usage.window });
    } catch (error) {
      onError(error, 'reading context usage');
    }
  }

  function endTurn(live: Live, status: 'done' | 'interrupted' | 'error', error?: string) {
    const turn = live.turn;
    if (!turn) return;
    const lost = status === 'error' && lostSession(live, turn, error);
    live.turn = null;
    releaseSubagents(live.spaceId);
    clearTimeout(live.backgroundTimer);
    if (turn.partial.trim()) entry(live, 'assistant', turn.partial);
    deps.snapshots
      ?.take(live.spaceId, live.cwd, turn.id, 'after')
      .catch((e: unknown) => onError(e, 'saving the files after a turn'));
    const costUsd = costOf(turn.usage, prices(live.provider));
    for (const tool of turn.tools.values()) tool.end({ outcome: 'interrupted' });
    turn.tools.clear();
    turn.call.end({
      outcome: status === 'done' ? 'ok' : status,
      usage: turn.usage,
      costUsd,
      ...(error ? { error } : {}),
    });
    store.finishTurn(turn.id, {
      status,
      usage: turn.usage,
      costUsd,
      ...(turn.providerCost !== undefined ? { providerCostUsd: turn.providerCost } : {}),
      ...(error ? { error } : {}),
    });
    try {
      const now = spaces.get(live.spaceId).status;
      if (now === 'working')
        spaces.setStatus(
          live.spaceId,
          turn.prevStatus === 'working' ? 'waiting' : turn.prevStatus,
          'turn_ended',
        );
    } catch (e) {
      onError(e, 'restoring the space status');
    }
    deps.inbox?.release(live.spaceId);
    if (lost) return void startOver(live, turn);
    // A limit or a dropped connection: the work carries on by itself once nothing holds it.
    let carry: 'carry_on' | void = undefined;
    try {
      carry = options.onTurnEnd?.(live.spaceId, live.provider.id, {
        status,
        ...(error ? { error } : {}),
        limited: turn.limited,
      });
    } catch (e) {
      onError(e, 'after a turn');
    }
    if (turn.limited) holdCarryOn(live.spaceId, CARRY_ON_TEXT.limit);
    else if (carry === 'carry_on') holdCarryOn(live.spaceId, CARRY_ON_TEXT.offline);
    if (live.closed) return;
    void refreshContext(live);
    if (live.compactPending) void live.session.compact().catch((e) => onError(e, 'compact after turn'));
    const held = heldOf(live.spaceId).length > 0;
    if (live.waiting.length && (held || holdOf(live.spaceId))) {
      // Behind what is held already, in the order you wrote them.
      for (const w of live.waiting.splice(0)) holdMessage(live.spaceId, w.text);
      scheduleIdleClose(live);
    } else if (live.waiting.length) startTurn(live, live.waiting.splice(0));
    else scheduleIdleClose(live);
  }

  /**
   * A resumed session the agent says it doesn't have, before it confirmed it: the saved session
   * is gone (its files were cleared, or the agent can't keep sessions across restarts). Any other
   * failure keeps the session. Once per turn.
   */
  function lostSession(live: Live, turn: LiveTurn, error?: string): boolean {
    return (
      Boolean(live.resumed) &&
      !turn.retried &&
      !turn.limited &&
      !live.sessionId &&
      [error ?? '', ...turn.errors].some(isLostSession)
    );
  }

  /** The chapter starts a new session, says so, and sends the turn's messages again. */
  async function startOver(live: Live, turn: LiveTurn) {
    const waiting = live.waiting.splice(0);
    store.updateChapter(live.chapterId, { agentSessionId: null, resumeAt: null, usageMark: null });
    entry(live, 'system', SESSION_LOST_NOTE, { sessionLost: true });
    await closeLive(live);
    try {
      const next = await ensureLive(live.spaceId);
      next.waiting.push(...waiting);
      if (next.turn) next.waiting.unshift(...turn.messages.map((m) => ({ ...m, at: Date.now() })));
      else startTurn(next, turn.messages, true);
    } catch (e) {
      onError(e, 'starting a new session');
    }
  }

  function scheduleIdleClose(live: Live) {
    clearTimeout(live.idleTimer);
    if (idleCloseMs <= 0) return;
    live.idleTimer = setTimeout(() => {
      if (!live.turn && !live.waiting.length) void closeLive(live);
    }, idleCloseMs);
    live.idleTimer.unref?.();
  }

  async function closeLive(live: Live) {
    live.closed = true;
    clearTimeout(live.idleTimer);
    clearTimeout(live.backgroundTimer);
    releaseSubagents(live.spaceId);
    if (lives.get(live.spaceId) === live) lives.delete(live.spaceId);
    await live.session.close().catch((e) => onError(e, 'closing a session'));
  }

  function startTurn(live: Live, messages: { id: string; text: string }[], retry = false) {
    clearTimeout(live.idleTimer);
    live.suggestion = null;
    const space = spaces.get(live.spaceId);
    const row = store.startTurn({ spaceId: live.spaceId, chapterId: live.chapterId, model: live.model });
    live.turn = {
      id: row.id,
      startedAt: row.startedAt,
      partial: '',
      activity: null,
      steps: 0,
      usage: {},
      providerCost: undefined,
      background: false,
      limited: false,
      messages,
      retried: retry,
      errors: [],
      prevStatus: space.status,
      sent: false,
      held: [],
      call: calls.start({
        kind: 'turn',
        service: live.provider.id,
        name: 'turn',
        spaceId: live.spaceId,
        turnId: row.id,
        model: live.model,
        at: row.startedAt,
      }),
      tools: new Map(),
    };
    if (!retry) for (const m of messages) entry(live, 'user', m.text, { messageId: m.id });
    if (space.status !== 'working') spaces.setStatus(live.spaceId, 'working', 'turn_started');
    const turn = live.turn;
    let note: string | undefined;
    try {
      note = options.turnNote?.(live.spaceId);
    } catch (e) {
      onError(e, 'the travel note');
    }
    // The level changed since the agent was told: the turn carries the new one.
    const level = space.autonomy !== live.level ? autonomyChangedNote(space.autonomy) : undefined;
    live.level = space.autonomy;
    const text = [note, level, ...messages.map((m) => m.text)].filter(Boolean).join('\n\n');
    const send = () => {
      if (live.turn !== turn || live.closed || !turn) return;
      try {
        live.session.send({ text, id: messages[0]!.id });
        turn.sent = true;
        for (const m of turn.held.splice(0)) live.session.send({ ...m, now: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!lostSession(live, turn, message)) entry(live, 'error', message);
        endTurn(live, 'error', message);
      }
    };
    // The files as the turn found them, saved before the agent can touch them.
    const saving = deps.snapshots?.take(live.spaceId, live.cwd, row.id, 'before');
    if (!saving) return send();
    saving.catch((e: unknown) => onError(e, 'saving the files before a turn')).finally(send);
  }

  /** Send now: into the running turn, or right after its first message if that is still waiting. */
  function pushNow(live: Live, message: { text: string; id: string }) {
    if (live.turn && !live.turn.sent) live.turn.held.push(message);
    else live.session.send({ ...message, now: true });
  }

  /** What holds a space's next turn, for the panel. A slot shows only once something waits. */
  function shownHold(spaceId: string): TurnHold | null {
    const hold = holdOf(spaceId, { peek: true });
    if (hold?.reason === 'slot' && !heldOf(spaceId).length) return memoryWait(spaceId);
    return hold ?? memoryWait(spaceId);
  }

  /** Layer 6, for the panel: Strukt's steps wait for memory. */
  function memoryWait(spaceId: string): TurnHold | null {
    const level = memoryHold();
    if (!level) return null;
    const held = heldOf(spaceId);
    return held.length && held.every((m) => m.fromStrukt) ? { reason: 'memory', level } : null;
  }

  function liveOf(spaceId: string): Live | undefined {
    const live = lives.get(spaceId);
    return live && !live.closed ? live : undefined;
  }

  /**
   * Sends held messages whose hold is over, as one turn per space (the engine, every few
   * seconds, and Carry on now). Returns the spaces that got their turn.
   */
  async function releaseHeld(only?: string, force = false): Promise<string[]> {
    const released: string[] = [];
    for (const spaceId of only ? [only] : heldInLine()) {
      if (liveOf(spaceId)?.turn || starting.has(spaceId) || holdOf(spaceId) || takenOver.has(spaceId))
        continue;
      // Layer 6: only Strukt's own steps waiting, and memory is short: they keep waiting.
      if (!force && memoryHold() && heldOf(spaceId).every((m) => m.fromStrukt)) continue;
      let space: Space;
      try {
        space = spaces.get(spaceId);
      } catch {
        continue;
      }
      if (space.status === 'archived' || space.status === 'paused' || !space.worktreePath) continue;
      try {
        const live = await ensureLive(spaceId);
        if (live.turn) continue;
        const messages = takeHeld(spaceId);
        if (!messages.length) continue;
        startTurn(live, messages);
        released.push(spaceId);
      } catch (error) {
        onError(error, 'sending held messages');
      }
    }
    return released;
  }

  return {
    sessionExtras,
    /**
     * Running sessions that use these MCP servers get them again with the secrets read now, after
     * their OAuth tokens were refreshed: a session that runs for hours keeps working. A session
     * whose provider can't do it keeps the token it started with until its next session.
     */
    async refreshMcpServers(serverIds: readonly string[]): Promise<number> {
      let reached = 0;
      for (const live of lives.values()) {
        if (live.closed || !live.session.refreshMcpServers) continue;
        const ids = serverIds.filter((id) => live.mcpServers.includes(id));
        if (!ids.length) continue;
        try {
          await live.session.refreshMcpServers(ids);
          reached++;
        } catch (error) {
          onError(error, 'giving a session its refreshed MCP sign-in');
        }
      }
      return reached;
    },
    /**
     * Sends a message. With no turn running it starts one; during a turn it waits, unless `now`
     * pushes it into the running turn.
     */
    async send(
      spaceId: string,
      input: { text: string; now?: boolean; fromYou?: boolean },
    ): Promise<{ waiting: WaitingMessage | null }> {
      const text = input.text.trim();
      if (!text) throw new StruktError('INVALID_INPUT', 'Write a message first.');
      // Taken over in a terminal: it waits until you hand the session back.
      if (takenOver.has(spaceId)) {
        spaces.get(spaceId);
        return { waiting: holdMessage(spaceId, text) };
      }
      // Offline or on a usage limit: it waits (kept across restarts) and goes by itself later.
      const held = liveOf(spaceId)?.turn ? null : holdOf(spaceId);
      if (held) {
        spaces.get(spaceId);
        const waiting = holdMessage(spaceId, text);
        try {
          options.onHeld?.(spaceId, held);
        } catch (error) {
          onError(error, 'telling what holds a turn');
        }
        return { waiting };
      }
      // Layer 6: Strukt's own next step waits for memory instead of starting a turn.
      if (!input.fromYou && !liveOf(spaceId)?.turn && memoryHold()) {
        spaces.get(spaceId);
        return { waiting: holdMessage(spaceId, text, true) };
      }
      const live = await ensureLive(spaceId);
      const id = newId('msg');
      if (!live.turn) {
        startTurn(live, [...takeHeld(spaceId), { id, text }]);
        return { waiting: null };
      }
      if (input.now && live.provider.capabilities.sendNow && !live.turn.background) {
        entry(live, 'user', text, { messageId: id, now: true });
        pushNow(live, { text, id });
        return { waiting: null };
      }
      const waiting = { id, text, at: Date.now() };
      live.waiting.push(waiting);
      return { waiting };
    },

    /** Pushes a waiting message into the running turn (Send now). */
    sendNow(spaceId: string, waitingId: string): void {
      if (heldOf(spaceId).some((m) => m.id === waitingId)) {
        let hold = holdOf(spaceId, { peek: true });
        // Offline, Send anyway: the check may be wrong (a blocked address). It goes now; if the
        // turn gets through, the connection counts as back.
        if (hold?.reason === 'offline') {
          sendAnyway.add(spaceId);
          hold = holdOf(spaceId, { peek: true });
          if (hold) sendAnyway.delete(spaceId);
          else {
            void releaseHeld(spaceId, true).finally(() => sendAnyway.delete(spaceId));
            return;
          }
        }
        // Waiting for a work slot, Send now: you decided it goes past the slots this once.
        if (hold?.reason === 'slot') {
          pastSlots.add(spaceId);
          void releaseHeld(spaceId, true).finally(() => pastSlots.delete(spaceId));
          return;
        }
        if (hold)
          throw new StruktError(
            'CONFLICT',
            hold.reason === 'usage_limit'
              ? `The ${hold.limit} is used up. Carry on now to send it anyway.`
              : hold.reason === 'budget'
                ? 'The monthly AI budget is reached. Raise it or carry on once from the card.'
                : "You're offline. It goes by itself when the connection is back.",
          );
        // Send now on a step waiting for memory: you decided it goes.
        void releaseHeld(spaceId, true);
        return;
      }
      const live = liveOf(spaceId);
      const index = live?.waiting.findIndex((w) => w.id === waitingId) ?? -1;
      if (!live || index < 0) throw new StruktError('NOT_FOUND', 'That message was already sent.');
      const [waiting] = live.waiting.splice(index, 1);
      if (!live.turn) {
        startTurn(live, [waiting!]);
        return;
      }
      if (!live.provider.capabilities.sendNow)
        throw new StruktError('CONFLICT', `${live.provider.displayName} can't take messages during a turn.`);
      entry(live, 'user', waiting!.text, { messageId: waiting!.id, now: true });
      pushNow(live, { text: waiting!.text, id: waiting!.id });
    },

    /** Takes a waiting message back; returns its text for the message box. */
    cancelWaiting(spaceId: string, waitingId: string): { text: string } {
      const held = heldOf(spaceId).find((m) => m.id === waitingId);
      if (held) {
        db.delete(heldMessages).where(eq(heldMessages.id, waitingId)).run();
        return { text: held.fromStrukt ? '' : held.text };
      }
      const live = liveOf(spaceId);
      const index = live?.waiting.findIndex((w) => w.id === waitingId) ?? -1;
      if (!live || index < 0) throw new StruktError('NOT_FOUND', 'That message was already sent.');
      return { text: live.waiting.splice(index, 1)[0]!.text };
    },

    /** Stop: ends the running turn. Messages that were waiting go next, unless you cancel them. */
    async interrupt(spaceId: string): Promise<{ stopped: boolean }> {
      const live = liveOf(spaceId);
      if (!live?.turn) return { stopped: false };
      if (live.turn.background) {
        endTurn(live, 'done');
        return { stopped: true };
      }
      // Stopped while its files were being saved: the agent never got the message.
      if (!live.turn.sent) {
        endTurn(live, 'interrupted');
        return { stopped: true };
      }
      try {
        await live.session.interrupt();
      } catch (error) {
        onError(error, 'interrupting');
        endTurn(live, 'interrupted');
      }
      return { stopped: true };
    },

    /** Switches the model (and effort) for this space's session and its next chapters. */
    async setModel(spaceId: string, model: string, effort?: Effort): Promise<void> {
      const open = store.openChapter(spaceId);
      const provider = providerFor(open?.agentProvider ?? settings.get({ spaceId })['ai.provider']);
      const info = (await modelsOf(provider)).find((m) => m.id === model);
      if (!info) throw new StruktError('INVALID_INPUT', `${provider.displayName} has no model ${model}.`);
      if (effort && !info.efforts.includes(effort))
        throw new StruktError('INVALID_INPUT', `${info.label} doesn't take effort ${effort}.`);
      spaces.setModel(spaceId, model, effort ?? null);
      if (open) store.updateChapter(open.id, { model, effort: effort ?? null });
      const live = liveOf(spaceId);
      if (live) {
        live.model = model;
        live.effort = effort;
        await live.session.setModel(model, effort);
      }
    },

    /** Compacts the context now, or when the running turn ends. */
    async compact(spaceId: string): Promise<{ queued: boolean }> {
      const live = await ensureLive(spaceId);
      if (!live.provider.capabilities.compact)
        throw new StruktError('CONFLICT', `${live.provider.displayName} can't compact its context.`);
      live.compactPending = true;
      if (live.turn) return { queued: true };
      await live.session.compact();
      return { queued: false };
    },

    /** Closes every live session on a provider (an experimental one turned off). */
    async closeProvider(providerId: string): Promise<void> {
      const on = [...lives.values()].filter((l) => l.provider.id === providerId);
      for (const live of on) {
        live.waiting.length = 0;
        if (live.turn) endTurn(live, 'interrupted', `${live.provider.displayName} was turned off.`);
      }
      await Promise.all(on.map(closeLive));
    },

    /** Closes the space's live session (a new chapter starts its own). */
    async closeSession(spaceId: string): Promise<void> {
      const live = lives.get(spaceId);
      if (live) await closeLive(live);
    },

    isRunning(spaceId: string): boolean {
      return Boolean(liveOf(spaceId)?.turn);
    },

    /** Turns running now, with when each started (the governor stops the newest under pressure). */
    runningTurns(): { spaceId: string; startedAt: number }[] {
      const out: { spaceId: string; startedAt: number }[] = [];
      for (const live of lives.values())
        if (live.turn && !live.closed && !live.turn.background)
          out.push({ spaceId: live.spaceId, startedAt: live.turn.startedAt });
      return out;
    },

    hasRunningTurns(): boolean {
      for (const live of lives.values()) if (live.turn && !live.closed) return true;
      return false;
    },

    state(spaceId: string): LiveState {
      const live = liveOf(spaceId);
      const open = store.openChapter(spaceId);
      const provider =
        live?.provider ?? providerFor(open?.agentProvider ?? settings.get({ spaceId })['ai.provider']);
      const { model, effort } = live ?? choice(spaceId, open, provider);
      const window =
        live?.context.window ||
        open?.contextWindow ||
        cachedModels(provider).find((m) => m.id === model)?.contextWindow ||
        0;
      const context = { used: live?.context.used ?? open?.contextUsed ?? 0, window };
      const pct = percent(context);
      const turn = live?.turn;
      return {
        status: turn ? (turn.background ? 'background' : 'working') : 'idle',
        turnId: turn?.id ?? null,
        startedAt: turn?.startedAt ?? null,
        partial: turn?.partial ?? '',
        activity: turn?.activity ?? null,
        steps: turn?.steps ?? 0,
        waiting: [
          ...heldOf(spaceId).map((r) => ({ id: r.id, text: r.text, at: r.createdAt })),
          ...(live ? live.waiting.map((w) => ({ ...w })) : []),
        ],
        hold: turn ? null : shownHold(spaceId),
        provider: provider.id,
        model,
        effort: effort ?? null,
        context: { ...context, percent: pct },
        suggestNewChapter: pct >= settings.get({ spaceId })['ai.suggestChapterAt'],
        compactPending: live?.compactPending ?? false,
        sessionOpen: Boolean(live),
        suggestion:
          !turn && live?.suggestion && settings.get({ spaceId })['ai.promptSuggestions']
            ? live.suggestion
            : null,
        takenOver: takenOver.has(spaceId),
        capabilities: {
          sendNow: provider.capabilities.sendNow,
          compact: provider.capabilities.compact,
          fork: provider.capabilities.fork,
          effort: provider.capabilities.effort,
          takeOver: Boolean(provider.takeOverCommand),
          rollback: Boolean(provider.capabilities.rollback),
        },
      };
    },

    /**
     * Rollback (D22.1): the conversation goes back to just before one of your messages. The
     * session closes, and the next one continues from the end of the turn before that message as
     * a fork (or starts fresh when it was the first). The message and everything after it stay in
     * the transcript under a mark that folds them as the earlier attempt. Files stay as they are:
     * the mark lists what those turns wrote, so you can revert it (`revertAttempt`).
     */
    async rollback(spaceId: string, seq: number): Promise<{ mark: TranscriptEntry; rollback: RollbackMark }> {
      if (takenOver.has(spaceId))
        throw new StruktError('CONFLICT', 'You took this session over in a terminal. Hand it back first.');
      if (liveOf(spaceId)?.turn || starting.has(spaceId))
        throw new StruktError('CONFLICT', 'A turn is running. Stop it or wait for it to end, then edit.');
      const chapter = store.openChapter(spaceId);
      if (!chapter) throw new StruktError('NOT_FOUND', 'There is no conversation to edit yet.');
      const provider = providerFor(chapter.agentProvider ?? settings.get({ spaceId })['ai.provider']);
      if (!provider.capabilities.rollback)
        throw new StruktError('CONFLICT', `${provider.displayName} can't go back to an earlier message.`);
      const entry = store.entryAt(chapter.id, seq);
      if (!entry || entry.kind !== 'user' || !entry.turnId || entry.data.now)
        throw new StruktError('NOT_FOUND', 'That message can’t be edited.');
      const marks = store.rollbacks(chapter.id).flatMap((m) => rollbackOf(m) ?? []);
      const folded = new Set(marks.flatMap((m) => m.turns));
      if (folded.has(entry.turnId) || marks.some((m) => seq >= m.from && seq <= m.to))
        throw new StruktError('CONFLICT', 'That message is in an earlier attempt. Edit one after it.');
      const kept = store.chapterTurns(chapter.id).filter((t) => !folded.has(t.id));
      const index = kept.findIndex((t) => t.id === entry.turnId);
      if (index < 0) throw new StruktError('NOT_FOUND', 'That message can’t be edited.');
      const previous = index > 0 ? kept[index - 1]! : null;
      const point = previous?.resumePoint;
      if (previous && !point)
        throw new StruktError(
          'CONFLICT',
          'Strukt can’t go back to before this message: the turn before it ended with no point to continue from. Edit a later message, or start a new chapter.',
        );
      const dropped = kept.slice(index);
      const live = lives.get(spaceId);
      if (live) await closeLive(live);
      store.updateChapter(
        chapter.id,
        point
          ? { agentSessionId: point.sessionId, resumeAt: point.at, usageMark: point.totals ?? null }
          : { agentSessionId: null, resumeAt: null, usageMark: null },
      );
      const files = [...new Set(dropped.flatMap((t) => store.aiWrittenFiles(spaceId, t.id)))].sort();
      const last = store.entries(chapter.id, { limit: 1 }).at(-1)?.seq ?? seq;
      const rollback: RollbackMark = {
        from: seq,
        to: last,
        turns: dropped.map((t) => t.id),
        files: files.slice(0, 50),
        fileCount: files.length,
      };
      const mark = store.append({
        spaceId,
        chapterId: chapter.id,
        kind: 'system',
        text: 'You edited a message. The earlier attempt is kept above it.',
        data: { rollback: rollback as unknown as Json },
      });
      deps.database.events.append({
        type: 'ai.rolled_back',
        subjectType: 'space',
        subjectId: spaceId,
        data: { chapterId: chapter.id, from: seq, turns: rollback.turns.length, files: files.length },
      });
      return { mark, rollback };
    },

    /** The default provider's models, for the model picker. */
    async models(spaceId?: string): Promise<{ provider: string; models: ModelInfo[] }> {
      const id = spaceId
        ? (store.openChapter(spaceId)?.agentProvider ?? settings.get({ spaceId })['ai.provider'])
        : settings.get()['ai.provider'];
      const provider = providerFor(id);
      return { provider: provider.id, models: await modelsOf(provider) };
    },

    providerFor,
    modelsOf,
    releaseHeld,
    subagentsFor,

    /**
     * Automatic model choice for work outside a space's session (chats, reviews): the route for
     * this kind of work when `ai.autoModel` is on where it runs, else null. Callers check a model
     * you picked first.
     */
    async route(
      workload: Workload,
      provider: AgentProvider,
      scope: { spaceId?: string; projectId?: string } = {},
    ): Promise<{ model: string; effort?: Effort } | null> {
      if (!settings.get(scope)['ai.autoModel']) return null;
      const r = routeModel(workload, await modelsOf(provider));
      return r ? { model: r.model, ...(r.effort ? { effort: r.effort } : {}) } : null;
    },

    /**
     * What automatic model choice picks for each kind of work with the default provider now:
     * for Settings, so you see the model and effort each starts on.
     */
    async routes(projectId?: string): Promise<{
      provider: string;
      auto: boolean;
      routes: {
        workload: Workload;
        label: string;
        why: string;
        model: string;
        modelLabel: string;
        effort: Effort | null;
      }[];
    }> {
      const s = settings.get(projectId ? { projectId } : {});
      const provider = providerFor(s['ai.provider']);
      const models = await modelsOf(provider);
      const routes = WORKLOADS.flatMap((w) => {
        if (w === 'subagent' && !provider.capabilities.subagents) return [];
        const r = routeModel(w, models);
        if (!r) return [];
        const p = WORKLOAD_PROFILES[w];
        return [
          {
            workload: w,
            label: p.label,
            why: p.why,
            model: r.model,
            modelLabel: models.find((m) => m.id === r.model)?.label ?? r.model,
            effort: r.effort ?? null,
          },
        ];
      });
      return { provider: provider.id, auto: s['ai.autoModel'], routes };
    },

    /** The governor's sub-agent rule for chats outside spaces (Home), given how many run there. */
    subagentLimit(running: number): string | null {
      return options.subagentLimit?.(running) ?? null;
    },

    /** The provider's own slash commands for a space, as its last session listed them. */
    providerCommands(spaceId: string): string[] {
      return providerCommands.get(providerIdOf(spaceId)) ?? [];
    },

    /**
     * Take over (D5.7): closes Strukt's side of the session and returns the command that opens
     * it in a terminal. Only between turns. Until you hand it back, nothing is sent from here.
     */
    async takeOver(spaceId: string): Promise<{ command: string[]; cwd: string }> {
      const space = spaces.get(spaceId);
      if (!space.worktreePath) throw new StruktError('CONFLICT', 'This space has no folder yet.');
      if (liveOf(spaceId)?.turn || starting.has(spaceId))
        throw new StruktError(
          'CONFLICT',
          'A turn is running. Stop it or wait for it to end, then take over.',
        );
      const chapter = store.openChapter(spaceId);
      const provider = providerFor(chapter?.agentProvider ?? settings.get({ spaceId })['ai.provider']);
      if (!provider.takeOverCommand)
        throw new StruktError('CONFLICT', `${provider.displayName} can't be opened in a terminal.`);
      if (!chapter?.agentSessionId)
        throw new StruktError('CONFLICT', 'There is no session to take over yet. Send a first message.');
      const live = lives.get(spaceId);
      if (live) {
        // Messages waiting for the turn wait for you to hand the session back.
        for (const w of live.waiting.splice(0)) holdMessage(spaceId, w.text);
        await closeLive(live);
      }
      takenOver.add(spaceId);
      store.append({
        spaceId,
        chapterId: chapter.id,
        kind: 'system',
        text: 'You took this session over in a terminal.',
        data: { takeOver: true },
      });
      return { command: provider.takeOverCommand(chapter.agentSessionId), cwd: space.worktreePath };
    },

    /** Hands a taken-over session back: the next message resumes it here. */
    async handBack(spaceId: string): Promise<{ ok: true }> {
      spaces.get(spaceId);
      if (!takenOver.delete(spaceId)) return { ok: true };
      const chapter = store.openChapter(spaceId);
      if (chapter)
        store.append({
          spaceId,
          chapterId: chapter.id,
          kind: 'system',
          text: 'You handed the session back. What you did in the terminal is part of it.',
          data: { handBack: true },
        });
      void releaseHeld(spaceId);
      return { ok: true };
    },
    /** Spaces with messages held for the connection or a limit. */
    heldSpaces,
    /**
     * Spaces whose held messages wait only for a work slot (ADR 0038), with when each started
     * waiting. The governor lines them up, priority spaces first.
     */
    slotWaiters(): { spaceId: string; since: number }[] {
      const out: { spaceId: string; since: number }[] = [];
      for (const spaceId of heldInLine()) {
        if (takenOver.has(spaceId) || liveOf(spaceId)?.turn) continue;
        let space: Space;
        try {
          space = spaces.get(spaceId);
        } catch {
          continue;
        }
        if (space.status === 'archived' || space.status === 'paused' || !space.worktreePath) continue;
        if (holdOf(spaceId, { slot: true })) continue;
        const first = heldOf(spaceId)[0];
        if (first) out.push({ spaceId, since: first.createdAt });
      }
      return out;
    },

    /** Ends every session; running turns are recorded as interrupted. */
    async shutdown(): Promise<void> {
      const all = [...lives.values()];
      for (const live of all) {
        live.waiting.length = 0;
        const turnId = live.turn?.id;
        if (!turnId) continue;
        endTurn(live, 'interrupted', 'Strukt stopped during this turn.');
        // Said in the conversation under what it wrote, so a cut-off turn doesn't look finished.
        store.append({
          spaceId: live.spaceId,
          chapterId: live.chapterId,
          turnId,
          kind: 'system',
          text: ENGINE_STOPPED_SPACE_TURN,
        });
      }
      await Promise.all(all.map(closeLive));
    },
  };
}
export type AgentRuntime = ReturnType<typeof createAgentRuntime>;

/** Under a space's turn the engine stopped in the middle of (a restart, an update or a quit). */
export const ENGINE_STOPPED_SPACE_TURN =
  'The engine stopped during this turn. Send a message to go on. The session keeps what it did so far.';

/** An option the agent marks as its recommendation: "(Recommended)" or "Recommended: …". */
const RECOMMENDED = /^recommended\b|\(recommended\)/i;

/** The approval card's title, from what the tool would do. */
function approvalTitle(call: ToolCall): string {
  if (call.tool === 'Bash') return 'Run this command?';
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(call.tool)) return 'Change this file?';
  if (call.tool.startsWith('mcp__')) return `Use ${call.tool.split('__').slice(2).join(' ')}?`;
  return `Use ${call.tool}?`;
}

function approvalDetail(call: ToolCall): string {
  const i = call.input;
  const text =
    typeof i.command === 'string'
      ? i.command
      : typeof i.file_path === 'string'
        ? i.file_path
        : typeof i.url === 'string'
          ? i.url
          : JSON.stringify(i);
  return text.slice(0, 4000);
}
