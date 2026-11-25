/**
 * Experimental integrations (ADR 0034): early providers, off by default and never checked on
 * release. These rules turn what an agent can do into where it may run and what it can't do yet,
 * for the engine (which enforces them) and for Settings › Connections (which shows them).
 * Browser-safe: no Node imports.
 */

/** The master switch. Off: no experimental provider is registered, probed or started. */
export const EXPERIMENTAL_SWITCH = 'experimental.integrations';
/** One switch per experimental provider, by id, inside this setting. */
export const EXPERIMENTAL_PROVIDERS = 'experimental.providers';

/** Whether an experimental provider is on: the master switch and its own. */
export function experimentalOn(
  settings: {
    readonly [EXPERIMENTAL_SWITCH]: boolean;
    readonly [EXPERIMENTAL_PROVIDERS]: Readonly<Record<string, boolean>>;
  },
  id: string,
): boolean {
  return settings[EXPERIMENTAL_SWITCH] && settings[EXPERIMENTAL_PROVIDERS][id] === true;
}

/** An experimental agent's name wherever you pick a provider: "Codex (experimental)". */
export const experimentalLabel = (name: string): string => `${name} (experimental)`;

/** The parts of an agent's capabilities that decide where it may run and what it can't do. */
export interface AgentSafety {
  /** Runs a hook before every tool call. */
  preToolHook: boolean;
  /** Asks the host before a tool runs. */
  permissionCallback: boolean;
  /** Starts under an OS sandbox. */
  sandbox: boolean;
  /** Runs Strukt's own tools (Home's). */
  hostTools?: boolean;
  mcp?: boolean;
  contextUsage?: boolean;
  skills?: boolean;
  fork?: boolean;
  /** Its token counts are estimates, not the service's own. */
  estimatedUsage?: boolean;
  /** May run commands itself instead of through Strukt's terminal (ACP agents, D26.3). */
  ownCommands?: boolean;
}

/** Where an agent session can run: a space, Home, or a read-only review. */
export type AgentPlace = 'space' | 'home' | 'review';

/** It can stop a tool before it runs: a hook, or a question to the host. */
const asks = (c: AgentSafety) => c.preToolHook || c.permissionCallback;

/**
 * Where an agent may run. A space needs a sandbox and a way to ask before every tool. Home runs
 * only Strukt's tools, so it needs those and a way to ask. A read-only review needs either the
 * sandbox or the question, so a write can be stopped.
 */
export function agentPlaces(c: AgentSafety): Record<AgentPlace, boolean> {
  return {
    space: c.sandbox && asks(c),
    home: Boolean(c.hostTools) && asks(c),
    review: c.sandbox || asks(c),
  };
}

/** Why an agent can't run in a place, in a line for the picker. Null when it can. */
export function whyNotIn(c: AgentSafety, place: AgentPlace): string | null {
  if (agentPlaces(c)[place]) return null;
  const where = place === 'space' ? 'in spaces' : place === 'home' ? 'as Home' : 'reviews';
  if (place === 'home' && !c.hostTools) return `It can't run Strukt's tools, so it can't run ${where}.`;
  if (place === 'space' && !c.sandbox && !asks(c))
    return `It has no sandbox and can't ask before commands, so it can't run ${where}.`;
  if (place === 'space' && !c.sandbox) return `It has no sandbox, so it can't run ${where}.`;
  return `It can't ask before commands, so it can't run ${where}.`;
}

/** Where it runs, for its card: "Spaces, Home and reviews", "Read-only reviews", "Nowhere yet". */
export function placesLabel(c: AgentSafety): string {
  const p = agentPlaces(c);
  const names = [p.space ? 'Spaces' : '', p.home ? 'Home' : '', p.review ? 'reviews' : ''].filter(Boolean);
  if (!names.length) return 'Nowhere yet';
  if (names.length === 1) return names[0] === 'reviews' ? 'Read-only reviews' : names[0]!;
  const list = `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return p.space ? list : list.replace('reviews', 'read-only reviews');
}

/**
 * What an agent can't do yet, from its capabilities (D23.6): the one list every card, confirm and
 * picker shows for it. Most important first.
 */
export function agentGaps(c: AgentSafety): string[] {
  return [
    asks(c) ? '' : 'Doesn’t ask before every command',
    c.sandbox ? '' : 'No sandbox: can’t run in spaces',
    c.ownCommands ? 'May run commands itself, not through Strukt' : '',
    c.estimatedUsage ? 'Usage is estimated' : '',
    c.hostTools === false ? 'Can’t run Strukt’s tools' : '',
    c.mcp === false ? 'No MCP servers' : '',
    c.contextUsage === false ? 'Doesn’t show how full its context is' : '',
    c.skills === false ? 'No skills' : '',
    c.fork === false ? 'Can’t fork a chat' : '',
  ].filter(Boolean);
}

/**
 * What a picker says under an agent's name in a place (D23.6): why it can't run there, else what
 * it can't do yet, from `agentGaps`. Null when there is nothing to say.
 */
export function pickerNote(
  c: AgentSafety,
  place: AgentPlace,
): { unavailable: string | null; gaps: string[] } {
  const unavailable = whyNotIn(c, place);
  // The sandbox line is about spaces: elsewhere it says nothing new.
  const gaps = agentGaps(c).filter((g) => place === 'space' || !g.startsWith('No sandbox'));
  return { unavailable, gaps: unavailable ? [] : gaps };
}
