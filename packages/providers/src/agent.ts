/**
 * The AI agent kind. The daemon talks to AI agents only through these types, so another agent
 * (Codex and more) plugs in without changing the rest of Strukt. Features that need a
 * capability a provider lacks are disabled or emulated, and the UI says so.
 */
import type { AgentErrorCode } from '@strukt/shared';

export type { AgentErrorCode } from '@strukt/shared';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

/** US dollars per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelInfo {
  /** The id the provider's API takes, e.g. `claude-opus-5-5`. */
  id: string;
  /** Shown in the model picker ("Opus 5.5"). */
  label: string;
  /** Effort levels the model accepts; empty when it has none. */
  efforts: readonly Effort[];
  defaultEffort?: Effort;
  /** Tokens of context the model can hold. */
  contextWindow: number;
  /** List prices, for estimating the cost of a turn. */
  price?: ModelPrice;
  /** The provider's default main model. */
  default?: boolean;
  /**
   * Where the model sits in its family, small to flagship (`routing.ts`). Automatic model choice
   * picks by tier, so a new model of a known tier slots in without code changes.
   */
  tier?: ModelTier;
  /** The model's version within its tier (5.5): the newest of a tier wins. */
  version?: number;
  /** Offered only when the account lists it (a model not every account can use). */
  onlyWhenListed?: boolean;
}

/** Capability tiers, smallest first. */
export const MODEL_TIERS = ['small', 'balanced', 'frontier', 'flagship'] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

/** What a provider can do. Strukt checks these before offering a feature. */
export interface AgentCapabilities {
  /** Runs a hook before every tool call (the policy guard needs it). */
  preToolHook: boolean;
  /** Asks the host before a tool runs (approvals). */
  permissionCallback: boolean;
  /** Can branch a session into a new one that shares its history. */
  fork: boolean;
  mcp: boolean;
  subagents: boolean;
  effort: boolean;
  /** Reports how full the context window is. */
  contextUsage: boolean;
  /** Can shrink its context on request (manual Compact). */
  compact: boolean;
  /** Can take a message into a turn that is already running (Send now). */
  sendNow: boolean;
  /** Can start its agent process under an OS sandbox (`SessionOptions.sandbox`). */
  sandbox: boolean;
  /** Loads agent skills handed to it (`SessionOptions.skills`). */
  skills: boolean;
  /** Runs tools Strukt hosts in its own process (`SessionOptions.hostTools`): Home's tools. */
  hostTools?: boolean;
  /** Its token counts are estimates, not the service's own (experimental agents may say so). */
  estimatedUsage?: boolean;
  /**
   * Has no questions, approvals, phases or to-dos of its own that reach Strukt, so a space's
   * session also gets Strukt's space tools (`ask_user`, `request_approval`, `add_todo`,
   * `set_phase`, `report_blocked`, `wait_for_memory`) with its host tools (D7.4, D23.1). Claude
   * leaves it out: its own tools already reach the requirement.
   */
  spaceTools?: boolean;
  /**
   * Can continue a session from an earlier point (`SessionOptions.resumeAt`, D22.1): its results
   * carry `resumeAt`, the point to continue from after that turn.
   */
  rollback?: boolean;
  /** Can suggest your next message after a turn (`SessionOptions.promptSuggestions`, D22.4). */
  promptSuggestions?: boolean;
  /** Honors `SessionOptions.coAuthor` itself. Others are told in their instructions. */
  attribution?: boolean;
  /**
   * May run commands and touch files itself, not only through the host's terminal and file
   * methods (D26.3). Its asks still reach the requirement, and the sandbox still holds.
   */
  ownCommands?: boolean;
}

/**
 * An MCP server handed to an agent session. Secrets are never in it: `secretEnv` and
 * `secretHeaders` name Keychain entries, and the provider reads them only when it starts the
 * server's process or connection.
 */
export type McpServerSpec =
  | {
      transport: 'stdio';
      command: string;
      args: readonly string[];
      /** Plain values, plus `STRUKT_PROCESS=mcp` so the governor never touches the server. */
      env: Readonly<Record<string, string>>;
      /** Variable name → secret name. */
      secretEnv: Readonly<Record<string, string>>;
    }
  | {
      transport: 'http' | 'sse';
      url: string;
      headers: Readonly<Record<string, string>>;
      /** Header name → secret name, with an optional prefix such as `Bearer `. */
      secretHeaders: Readonly<Record<string, { secret: string; prefix?: string }>>;
    };

/** What a host tool answers the agent. */
export interface HostToolResult {
  text: string;
  /** The call failed; the agent sees the text as the error. */
  isError?: boolean;
}

/**
 * A tool Strukt runs in its own process and hands to a session, such as Home's tools made
 * from the router. Providers expose them the way they expose MCP tools.
 */
export interface HostTool {
  /** Letters, digits, `_` and `-` only. */
  name: string;
  description: string;
  /**
   * The arguments as a zod object schema. Providers that need JSON Schema convert it; the
   * tool checks its arguments again in `run`. A proxied MCP server's tool (host-endpoint/proxy.ts)
   * holds its server's JSON Schema instead.
   */
  input: unknown;
  /** Only reads: the provider may mark it as safe to run without asking. */
  readOnly: boolean;
  run(args: Record<string, unknown>): Promise<HostToolResult>;
}

/** Host tools for one session, grouped under one server name. */
export interface HostToolSet {
  /** The server name the tools appear under (`strukt`). */
  server: string;
  tools: readonly HostTool[];
  /** The session gets only these tools: no file, shell or web tools of the provider's own. */
  only?: boolean;
  /**
   * Called when the session's MCP endpoint (D23.2) refuses a request: no token, or a wrong or
   * old one. Strukt records it as an event. Providers that run the tools in process never call it.
   */
  onRejected?: (rejection: { reason: 'missing' | 'wrong' }) => void;
}

/**
 * An agent program's own state folder (D23.4): where it keeps sessions and caches, which the
 * sandbox lets it write, and the files in it that change how it behaves (config, hooks, rules,
 * skills), which stay read-only. Paths start with `~/` for your home folder.
 */
export interface AgentStateFolders {
  dirs: readonly string[];
  /** Single files beside the folders (`~/.claude.json`). */
  files?: readonly string[];
  /** Inside each folder: what stays read-only. */
  protected: readonly string[];
  /**
   * The variable that moves the state folder (`CODEX_HOME`), when the program reads one: set in
   * the engine's environment, it replaces the first folder.
   */
  envVar?: string;
}

/**
 * Where an agent reads skills (D23.5). `folder`: a folder of its own that installs go to, by the
 * Skills CLI's agent id (`cliAgent`) where it has one, else Strukt links the skill there. `roots`:
 * it takes extra skill folders at session start (`SessionOptions.skills`). Neither: no skills.
 * An agent without `capabilities.skills` gets none, whatever its target says.
 */
export interface SkillsTarget {
  folder?: {
    /** The Skills CLI's `--agent` id, when the CLI knows the agent. */
    cliAgent?: string;
    /** Its global folder, `~/` for home. */
    global: string;
    /** Its folder inside a repo, relative to the repo's root. */
    repo?: string;
  };
  roots?: boolean;
}

/** A skill folder (holding SKILL.md) handed to an agent session. */
export interface SessionSkill {
  name: string;
  /** Absolute path of the skill's folder. */
  path: string;
}

export interface SessionOptions {
  /** The folder the agent works in: the space's worktree. */
  cwd: string;
  model: string;
  effort?: Effort;
  /** Continue this earlier session instead of starting fresh. */
  resume?: string;
  /** With `resume`: branch into a new session and leave the original untouched. */
  fork?: boolean;
  /**
   * With `resume` and `fork`: continue from this point of the earlier session (a result's
   * `resumeAt`), leaving out what came after it. Only when `capabilities.rollback`.
   */
  resumeAt?: string;
  /** Suggest a next message after each turn (a `suggestion` event). Only when `capabilities.promptSuggestions`. */
  promptSuggestions?: boolean;
  /**
   * The agent may credit itself in the commits and PR descriptions it writes (a Co-Authored-By
   * line). False or unset: it never does (the project's `ai.coAuthor`, off by default).
   */
  coAuthor?: boolean;
  /** The agent may read but never change files or run commands. */
  readOnly?: boolean;
  /**
   * The folder holds someone else's content (a PR checkout): the agent loads none of its settings,
   * hooks or commands, so nothing in it runs because a session started there.
   */
  untrustedFolder?: boolean;
  /** Extra environment for the agent process (space id, ports). Never secrets in logs. */
  env?: Readonly<Record<string, string>>;
  /** Added to the provider's own instructions. */
  instructions?: string;
  /**
   * What the session already reported before (its saved running totals), when it resumes or
   * forks one. Providers whose results carry running totals charge only the increase over it.
   */
  usageBaseline?: UsageTotals;
  /**
   * Run the agent process under this OS sandbox: a macOS Seatbelt profile for `sandbox-exec`
   * (built by @strukt/policy). Providers that can't wrap their process say so in `sandbox`. An
   * agent program with a sandbox of its own turns that off here, since Seatbelt can't nest; its
   * state folder (`ProviderManifest.agentState`) is protected in this profile instead (D23.4).
   */
  sandbox?: {
    profile: string;
    /** Environment that goes with the sandbox: where tools keep their caches inside it. */
    env?: Readonly<Record<string, string>>;
  };
  /** MCP servers the agent may use, by name. Only when `capabilities.mcp`. */
  mcpServers?: Readonly<Record<string, McpServerSpec>>;
  /**
   * Skills installed outside the agent's folder (globally, or in the repo but not in this
   * checkout) that the session loads. Only when `capabilities.skills`.
   */
  skills?: readonly SessionSkill[];
  /**
   * Decides every tool call before it runs (the policy guard), and asks you when it should
   * (approval and question cards). Providers use it where they have a pre-tool hook or a
   * permission callback (`capabilities.preToolHook`, `permissionCallback`).
   */
  toolPermit?: ToolPermit;
  /** Tools Strukt runs itself (Home's). Only when `capabilities.hostTools`. */
  hostTools?: HostToolSet;
  /**
   * Sub-agents. `max`: how many the session may run at once, 0 turns them off (Strukt's requirement
   * counts them; the provider only needs to offer the tool or not). `explore`: the model for
   * sub-agents that only search, read and summarize; edits and judgment stay on the main model.
   * Only when `capabilities.subagents`.
   */
  subagents?: { max: number; explore?: { model: string; effort?: Effort } };
}

/** One tool call the agent wants to make. */
export interface ToolCall {
  tool: string;
  input: Record<string, unknown>;
  /** The provider's id for the call. */
  id: string;
}

export type PermitVerdict =
  | { decision: 'allow' }
  | { decision: 'deny'; reason: string }
  | {
      decision: 'ask';
      reason: string;
      /** What the card may offer to allow for good in this project (`pnpm install`, an MCP tool). */
      alwaysAllow?: string;
    };

export interface QuestionPrompt {
  question: string;
  /** More context shown under the question (who asks and why). */
  detail?: string;
  /** Asked by a tool's server, not the agent: you always answer it, never Decide for me. */
  external?: boolean;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

export interface ToolPermit {
  /** The policy decision, before the call runs. Fast and synchronous. */
  check(call: ToolCall): PermitVerdict;
  /** Shows an approval card and resolves when you answer (or `signal` aborts: not allowed). */
  approve(call: ToolCall, reason: string, signal: AbortSignal): Promise<{ allow: boolean; message?: string }>;
  /**
   * Shows the agent's own questions (Claude's AskUserQuestion) as question cards and resolves
   * with your answers, keyed by question text. Null when you dismissed them without answering.
   */
  ask(questions: QuestionPrompt[], signal: AbortSignal): Promise<Record<string, string> | null>;
}

export interface UserMessage {
  text: string;
  /** Strukt's id for the message, echoed back where the provider supports it. */
  id?: string;
  /** Push it into the running turn instead of waiting for the turn to end. */
  now?: boolean;
}

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** A session's running totals: tokens per model and the provider's cost figure. */
export interface UsageTotals {
  usage: Record<string, TokenUsage>;
  costUsd: number;
}

export type TurnEndReason = 'done' | 'interrupted' | 'max_turns' | 'budget' | 'error';

/** What an edit changes in a file, from the tool's own input (before it runs). */
export interface ToolDiff {
  /** The file as the tool names it. */
  file: string;
  /** Each replaced span: the text before and after. Long spans are cut. */
  hunks: { old: string; new: string }[];
  /** Lines added and removed, leaving out lines the old and new text share at either end. */
  added: number;
  removed: number;
}

/** What a session reports. Text arrives as deltas while streaming, then once in full. */
export type AgentEvent =
  /** The session started. `commands`: the provider's own slash commands, when it lists them. */
  | { type: 'session'; sessionId: string; model: string; commands?: string[] }
  | { type: 'delta'; text: string }
  | { type: 'text'; text: string }
  /**
   * What the model thought before acting, as the provider summarizes it. `parentId`: the tool
   * call of the subagent it belongs to, when it isn't the main thread's.
   */
  | { type: 'reasoning'; text: string; parentId?: string }
  /** `parentId`: the subagent's tool call this one runs under. `diff`: what an edit changes. */
  | { type: 'tool_use'; id: string; name: string; input: unknown; parentId?: string; diff?: ToolDiff }
  | { type: 'tool_result'; toolUseId: string; ok: boolean; output: string; parentId?: string }
  /** The workflow phase the agent says it is in. */
  | { type: 'phase'; phase: string }
  /** A question for you, with the options the agent offers. */
  | { type: 'ask'; id: string; question: string; options: { label: string; description?: string }[] }
  /** The context was compacted; token counts before and after. */
  | { type: 'compact'; trigger: 'manual' | 'auto'; before: number; after?: number }
  /** Background tasks still running after (or during) a turn. */
  | { type: 'background'; running: number }
  | {
      type: 'result';
      ok: boolean;
      reason: TurnEndReason;
      /** Tokens per model this turn. */
      usage: Record<string, TokenUsage>;
      /** The provider's own cost figure, when it reports one. */
      costUsd?: number;
      durationMs: number;
      errors?: string[];
      /** The session's running totals after this turn, to resume from (`usageBaseline`). */
      totals?: UsageTotals;
      /** Where the session stands after this turn, to continue from it later (`resumeAt`). */
      resumeAt?: string;
    }
  /** A message you might send next, from the provider. Never sent by itself. */
  | { type: 'suggestion'; text: string }
  /** Something the session did by itself that you should know about. The turn goes on. */
  | { type: 'notice'; message: string }
  /** The provider's rate limit changed: share used, 0 to 1. */
  | { type: 'rate_limit'; limit: string; used: number; resetsAt?: number }
  /**
   * A limit stopped the turn (D16.5): a plan's usage limit, a spending limit or a rate limit
   * that outlasted the provider's own retries. `resetsAt` when the provider says when it ends.
   */
  | { type: 'usage_limit'; limit: string; resetsAt?: number; message: string }
  /** `code` says what the error is about, when the provider knows, so the app offers the right fix. */
  | { type: 'error'; message: string; code?: AgentErrorCode };

export interface ContextUsage {
  used: number;
  window: number;
}

export interface AgentSession {
  /** Every event until the session closes. Read it once. */
  readonly events: AsyncIterable<AgentEvent>;
  /** The provider's id for this session, known once it has started. */
  readonly sessionId: Promise<string>;
  /** Starts a turn, or waits for the running one (or joins it when `now` is set). */
  send(message: UserMessage): void;
  /** Ends the running turn. */
  interrupt(): Promise<void>;
  setModel(model: string, effort?: Effort): Promise<void>;
  contextUsage(): Promise<ContextUsage>;
  /**
   * Shrinks the context. Only when `capabilities.compact`, and only between turns. The session
   * reports a `compact` event when done, never a `result`.
   */
  compact(): Promise<void>;
  /**
   * Gives a running session these MCP servers again, with the secrets as they are now: a token
   * refreshed while the session ran reaches it without a restart. Servers it doesn't have are
   * left out. Optional: a provider without it keeps a server's first token until a new session.
   */
  refreshMcpServers?(serverIds: readonly string[]): Promise<void>;
  /** Ends the session; `events` finishes. */
  close(): Promise<void>;
}

/**
 * How the account is billed, as far as limits go (D16.5). `limited` plans have usage limits
 * that reset on a schedule (work waits for the reset); unlimited ones are billed per use and
 * only meet short rate limits (work retries after a short wait).
 */
export interface UsagePlan {
  limited: boolean;
  /** In plain words, for Settings and the limit card ("API key, billed per use"). */
  label: string;
}

/** One of a plan's usage windows, as the account reports it. */
export interface AccountWindow {
  /** The provider's name for the window (`five_hour`, `seven_day`), when it gives one. */
  key?: string;
  /** In plain words: "5-hour limit", "weekly limit". */
  limit: string;
  /** Share used, 0 to 1. */
  used: number;
  /** When the window resets, in ms since the epoch, when known. */
  resetsAt?: number;
}

/**
 * The account a provider signs in with, read without spending tokens. Never a credential, an
 * email or an organization: only where the sign-in comes from and what it allows.
 */
export interface AgentAccount {
  signedIn: boolean;
  /** Where the sign-in comes from, in the provider's words (an env variable, a login, a helper). */
  source: string | null;
  /** The plan's name ("max", "pro") when it is a plan. */
  plan: string | null;
  /** Which backend serves it ("firstParty", "bedrock"), when the provider says. */
  backend?: string;
  /** Ids of the models the account can use. Empty when the provider doesn't say. */
  models: string[];
  /** The plan's usage windows. Empty when it has none or they can't be read. */
  windows: AccountWindow[];
}

export interface AgentProvider {
  readonly id: string;
  readonly displayName: string;
  readonly capabilities: AgentCapabilities;
  models(): Promise<ModelInfo[]>;
  /** The account's plan. Without it Strukt assumes usage limits may apply. */
  plan?(): UsagePlan;
  /**
   * Reads the account without spending tokens: sign-in, models and usage windows. Null when it
   * can't be read. Providers may answer from a short cache.
   */
  account?(): Promise<AgentAccount | null>;
  startSession(options: SessionOptions): AgentSession;
  /**
   * Take over (D5.7): the command that opens a session interactively in a terminal, run in the
   * space's folder while Strukt keeps out of it. Providers without one can't be taken over.
   */
  takeOverCommand?(sessionId: string): string[];
}

/** Adds one turn's usage to a running total, per model. */
export function addUsage(
  total: Record<string, TokenUsage>,
  turn: Record<string, TokenUsage>,
): Record<string, TokenUsage> {
  const out: Record<string, TokenUsage> = { ...total };
  for (const [model, u] of Object.entries(turn)) {
    const t = out[model] ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    out[model] = {
      input: t.input + u.input,
      output: t.output + u.output,
      cacheRead: t.cacheRead + u.cacheRead,
      cacheWrite: t.cacheWrite + u.cacheWrite,
    };
  }
  return out;
}

/** Estimated cost in dollars, from list prices. Models without a price count as zero. */
export function costOf(
  usage: Record<string, TokenUsage>,
  prices: Record<string, ModelPrice | undefined>,
): number {
  let cost = 0;
  for (const [model, u] of Object.entries(usage)) {
    const p = prices[model];
    if (!p) continue;
    cost +=
      (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) /
      1e6;
  }
  return cost;
}
