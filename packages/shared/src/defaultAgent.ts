/**
 * Which agent is the default, and which model small calls use (ADR 0034, amended 9 November
 * 2026). The default follows what you have set up:
 *
 * - An agent you chose in Settings (`ai.provider`) that is connected is the default.
 * - Otherwise Claude, when it is connected. Out of the box `ai.provider` is Claude, so Claude
 *   comes first.
 * - With no Claude connected, Strukt suggests the connected agent that fits best and asks. Your
 *   answer is kept as `ai.provider`.
 *
 * Small calls (titles, handovers, PR descriptions) follow the default: its own small model, else
 * a connected text generator, else Claude's small model when Claude is connected.
 * Browser-safe: no Node imports.
 */
import type { AgentPlace } from './experimental';

/** Claude's agent id. */
export const CLAUDE_AGENT = 'claude';

/**
 * Another Claude account (D22.3): its own provider instance, named, with its own Claude Code state
 * folder and its own Keychain entries. Its agent id is `claude:<account id>`.
 */
export interface ClaudeAccount {
  id: string;
  name: string;
  /** An API key of its own, or a Claude plan through Connect Claude (`claude setup-token`). */
  auth: 'api_key' | 'claude_cli';
}

/** What an account id may be: short, lower case, safe in a path and a Keychain name. */
export const CLAUDE_ACCOUNT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The agent id of a Claude account. */
export const claudeAccountAgent = (accountId: string) => `${CLAUDE_AGENT}:${accountId}`;

/** The account a Claude agent id names, or null for the main Claude and other agents. */
export function claudeAccountOf(agentId: string | null | undefined): string | null {
  if (!agentId?.startsWith(`${CLAUDE_AGENT}:`)) return null;
  const id = agentId.slice(CLAUDE_AGENT.length + 1);
  return CLAUDE_ACCOUNT_ID.test(id) ? id : null;
}

/** Claude, on the main account or another one. */
export const isClaudeAgent = (agentId: string | null | undefined): boolean =>
  agentId === CLAUDE_AGENT || claudeAccountOf(agentId) !== null;

/** How an account shows in pickers: "Claude (Work)". */
export const claudeAccountLabel = (name: string) => `Claude (${name})`;

/** An agent Strukt could use as the default. */
export interface AgentOption {
  id: string;
  displayName: string;
  /** Signed in, or turned on (an experimental agent), so it can run now. */
  connected: boolean;
  experimental: boolean;
  /** Where it may run. Null when it isn't known (Claude runs everywhere). */
  places: Record<AgentPlace, boolean> | null;
}

export type DefaultAgent =
  /** The agent to use, and why: you chose it, or Claude is connected. */
  | { kind: 'agent'; id: string; why: 'chosen' | 'claude' }
  /** No Claude and nothing chosen: ask whether to use this one. */
  | { kind: 'ask'; suggestion: AgentOption }
  /** No agent is connected. */
  | { kind: 'none' };

const EVERYWHERE: Record<AgentPlace, boolean> = { space: true, home: true, review: true };

/** How well an agent fits as the default: spaces count most, then Home, then reviews. */
const fit = (a: AgentOption) => {
  const p = a.places ?? EVERYWHERE;
  return (p.space ? 4 : 0) + (p.home ? 2 : 0) + (p.review ? 1 : 0) + (a.experimental ? 0 : 0.5);
};

/** The connected agent that fits best: runs in the most places, stable before experimental. */
export function bestFitAgent(agents: readonly AgentOption[]): AgentOption | null {
  const ok = agents.filter((a) => a.connected);
  return [...ok].sort((a, b) => fit(b) - fit(a) || a.displayName.localeCompare(b.displayName))[0] ?? null;
}

/** The default agent from what you set up, and `chosen`, your `ai.provider`. */
export function defaultAgentFor(agents: readonly AgentOption[], chosen: string | null): DefaultAgent {
  const connected = (id: string) => agents.find((a) => a.id === id && a.connected);
  if (chosen && chosen !== CLAUDE_AGENT && connected(chosen))
    return { kind: 'agent', id: chosen, why: 'chosen' };
  if (connected(CLAUDE_AGENT)) return { kind: 'agent', id: CLAUDE_AGENT, why: 'claude' };
  const best = bestFitAgent(agents);
  return best ? { kind: 'ask', suggestion: best } : { kind: 'none' };
}

/** A model small calls could use. */
export interface SmallModelOption {
  id: string;
  /** The agent whose small model it is. Null: a text generator of its own. */
  agent: string | null;
  connected: boolean;
}

/**
 * The small model for small calls: the default agent's own, else a connected text generator,
 * else Claude's when Claude is connected. Null when none is connected.
 */
export function smallModelFor(
  defaultAgent: string | null,
  models: readonly SmallModelOption[],
): string | null {
  const ok = models.filter((m) => m.connected);
  const own = defaultAgent ? ok.find((m) => m.agent === defaultAgent) : undefined;
  if (own) return own.id;
  const generator = ok.find((m) => m.agent === null);
  if (generator && defaultAgent !== CLAUDE_AGENT) return generator.id;
  return ok.find((m) => m.agent === CLAUDE_AGENT)?.id ?? generator?.id ?? null;
}
