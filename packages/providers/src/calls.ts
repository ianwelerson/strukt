import type { AgentAccount, TokenUsage } from './agent';
import { isCallStopped, isInterrupted } from '@strukt/shared';

/**
 * Call tracking: every call Strukt or an agent makes to something outside this Mac (a model,
 * an MCP tool, a tracker or code host API) is reported here, with timing, tokens, cost and
 * outcome. Activity's Live flow and the usage report read them. Nothing leaves the Mac.
 */

/**
 * - `turn`: one agent turn (from your message to its result).
 * - `model`: one direct model call, like Strukt's own small-model calls.
 * - `tool`: one of the agent's built-in tools (Bash, Edit…); local, so not a service.
 * - `mcp`: one MCP tool call; its service is `mcp:<server>`.
 * - `api`: one HTTP call by a provider (tracker, code host, CMS).
 */
export const CALL_KINDS = ['turn', 'model', 'tool', 'mcp', 'api'] as const;
export type CallKind = (typeof CALL_KINDS)[number];

export const CALL_OUTCOMES = ['running', 'ok', 'error', 'interrupted'] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

/**
 * Who a call works for, so usage can say what you did and what ran on its own:
 * - `space`: a space's agent work.
 * - `home`: the Home chat.
 * - `setup:dashboard`, `setup:chat`, `setup:repo`: setting up a project (the dashboard
 *   builder, the project's chat, proposing repo settings). Each carries the project's id.
 * - `dashboard`: a dashboard's refresh, with no action of yours at that moment (its MCP calls,
 *   and the model reading a source's output when a widget asks for it).
 * - `review`: Code Review chats, reports and pre-reviews you start.
 * - `strukt`: Strukt's own work (titles, handovers, PR descriptions, automatic pre-reviews,
 *   tracker mapping), with the space's id when it was for one.
 * - `project`: older project chat turns, from before the setup purposes. Read, never written.
 */
export const CALL_PURPOSES = [
  'space',
  'home',
  'setup:dashboard',
  'setup:chat',
  'setup:repo',
  'dashboard',
  'review',
  'strukt',
  'project',
] as const;
export type CallPurpose = (typeof CALL_PURPOSES)[number];

export interface CallStart {
  kind: CallKind;
  /**
   * What the call reaches, grouped as Activity shows it: a provider id (`claude`, `github`,
   * `linear`) or `mcp:<server>`.
   */
  service: string;
  /** The tool, endpoint or job in a few words ("Bash", "handover", "GET /pulls"). Never a URL with a query. */
  name: string;
  purpose?: CallPurpose;
  spaceId?: string | null;
  /** The project a call without a space works for (a project chat's turns). */
  projectId?: string | null;
  turnId?: string | null;
  model?: string | null;
  /** When it started; now by default. */
  at?: number;
}

export interface CallEnd {
  outcome: Exclude<CallOutcome, 'running'>;
  /** Tokens per model, for model calls and turns. */
  usage?: Record<string, TokenUsage>;
  /** Estimated cost in dollars. */
  costUsd?: number;
  error?: string;
  at?: number;
}

export interface CallHandle {
  readonly id: string;
  /** The first token or byte arrived (for model calls: time to first token). */
  firstByte(at?: number): void;
  end(result: CallEnd): void;
}

/**
 * A rate-limit reading from a provider: how much of a limit is used, from response headers or
 * the provider's own events.
 */
export interface RateLimitReading {
  service: string;
  /** The model it applies to, when the limit is per model. */
  model?: string;
  /** What the limit counts, in plain words ("tokens per minute"). */
  limit: string;
  /** Share of the limit used, 0 to 1. */
  used: number;
  /** When the window resets (ms since the epoch). */
  resetsAt?: number;
  /** Where the reading came from ("API headers"). */
  source: string;
  at: number;
}

/** Where providers report their calls. Core stores them; tests and fakes use `NO_CALLS`. */
export interface CallRecorder {
  start(call: CallStart): CallHandle;
  rateLimit?(reading: RateLimitReading): void;
  /** The account a provider last read (its plan and every usage window), for the usage report. */
  account?(service: string, account: AgentAccount): void;
}

const noHandle: CallHandle = { id: '', firstByte: () => {}, end: () => {} };
export const NO_CALLS: CallRecorder = { start: () => noHandle };

/** Runs `fn` as one tracked call: ok when it resolves, error (with its message) when it throws. */
export async function trackCall<T>(
  recorder: CallRecorder | undefined,
  call: CallStart,
  fn: (handle: CallHandle) => Promise<T>,
  result?: (value: T) => Omit<CallEnd, 'outcome'>,
): Promise<T> {
  const handle = (recorder ?? NO_CALLS).start(call);
  try {
    const value = await fn(handle);
    handle.end({ outcome: 'ok', ...(result ? result(value) : {}) });
    return value;
  } catch (error) {
    // Cut by a sleep, a dropped connection or Stop: the call was interrupted, not failed.
    const cut = isInterrupted(error) || isCallStopped(error);
    handle.end({
      outcome: cut ? 'interrupted' : 'error',
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/** The service and tool of an MCP tool name (`mcp__server__tool`), or null for built-in tools. */
export function mcpTool(name: string): { server: string; tool: string } | null {
  const m = /^mcp__([^_](?:[^_]|_(?!_))*)__(.+)$/.exec(name);
  return m ? { server: m[1]!, tool: m[2]! } : null;
}
