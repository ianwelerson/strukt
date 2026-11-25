/**
 * Local ACP commands (D26.6) and ACP sign-ins (D26.5): agents you installed yourself, added in
 * Settings › Connections › Experimental integrations. Each is kept in `experimental.acpAgents` by
 * id, its key (when it takes one) in the Keychain, and joins the experimental integrations as an
 * agent on the generic ACP provider, off until you turn it on. The engine supplies what runs
 * programs (checking the executable, starting it, opening Terminal), so this module only keeps
 * the list and the rules.
 */
import type { ExperimentalProvider, SecretStore } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { createSettings } from './settings';

type Settings = ReturnType<typeof createSettings>;

export const ACP_AGENTS_SETTING = 'experimental.acpAgents';
/** Local agents' ids: `acp-` and a slug of the name. */
export const ACP_AGENT_ID = /^acp-[a-z0-9][a-z0-9-]{0,58}$/;
/** The most local agents Strukt keeps. */
export const MAX_ACP_AGENTS = 16;

const Name = z.string().trim().min(1).max(60);
const Command = z.string().trim().min(1).max(1024);
const Args = z.array(z.string().max(1000)).max(32);
const StateDir = z.string().trim().min(1).max(1024);
const KeyEnv = z
  .string()
  .trim()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'Use letters, digits and _ for the variable.');

/** A local agent as the setting keeps it. */
export const LocalAcpAgentSchema = z
  .object({ name: Name, command: Command, args: Args, stateDir: StateDir, keyEnv: KeyEnv.optional() })
  .strict();
export type LocalAcpAgentConfig = z.infer<typeof LocalAcpAgentSchema>;

export const AddAcpAgentInput = z
  .object({
    name: Name,
    /** The executable: a full path, or a name on the PATH. Strukt keeps its full path. */
    command: Command,
    args: Args.default([]),
    /** Its state folder (`~/.agent` or a full path), protected in the sandbox. */
    stateDir: StateDir,
    /** The variable its key goes in. */
    keyEnv: KeyEnv.optional(),
    /** Its key. It goes to the Keychain and nowhere else. */
    key: z.string().trim().min(8).max(4096).optional(),
    /** You saw that Strukt will run this program and said yes. */
    confirmed: z.boolean().optional(),
  })
  .strict();
export type AddAcpAgentInput = z.input<typeof AddAcpAgentInput>;

export const AcpAgentIdInput = z.object({ id: z.string().regex(ACP_AGENT_ID) }).strict();

export const AcpSignInInput = z
  .object({
    /** A local agent's id. */
    id: z.string().regex(ACP_AGENT_ID),
    /** One of its sign-in methods that runs in a terminal. */
    methodId: z.string().min(1).max(200),
    /** You saw the command and that it runs outside the sandbox, and said yes. */
    confirmed: z.boolean().optional(),
  })
  .strict();
export type AcpSignInInput = z.input<typeof AcpSignInInput>;

/** One sign-in method an agent lists. */
export interface AcpAuthMethod {
  id: string;
  name: string;
  description: string | null;
  /** It signs in by running the agent in Terminal. */
  terminal: boolean;
}

/** What checking an agent found: it starts, speaks the protocol and how it signs in. No tokens. */
export interface AcpCheckResult {
  id: string;
  ok: boolean;
  /** The agent's own name and version, when it gives them. */
  agent: { name: string; version: string } | null;
  protocolVersion: number | null;
  authMethods: AcpAuthMethod[];
  /** What went wrong, in plain words. Null when it passed. */
  problem: string | null;
}

/** What the engine does for local agents: everything that touches a program. */
export interface AcpHooks {
  /** The definition for a local agent: built only when its switch turns on. */
  define(id: string, agent: LocalAcpAgentConfig): ExperimentalProvider<'agent'>;
  /**
   * Checks an agent before it is added: the executable exists and runs, the state folder is a
   * full path that doesn't hold your home folder. Returns the executable's full path. Throws a
   * StruktError saying what is wrong.
   */
  validate(agent: LocalAcpAgentConfig): { command: string };
  /** Starts it and `initialize`s, under the sandbox. Spends no tokens. */
  check(id: string, agent: LocalAcpAgentConfig): Promise<AcpCheckResult>;
  /** Opens Terminal with the agent's sign-in method. Returns the command it runs. */
  signIn(id: string, agent: LocalAcpAgentConfig, methodId: string): Promise<{ command: string }>;
}

export interface AcpAgentsDeps {
  settings: Settings;
  secrets?: SecretStore;
  hooks?: AcpHooks;
  /** Turns an integration's switch off (and so removes it from the registry). */
  turnOff: (id: string) => void;
}

/** The Keychain entry for a local agent's key. */
export const acpAgentSecret = (id: string): string => `acp.${id}.key`;

/** `acp-` and a slug of the name, for a new agent's id. */
export function acpAgentId(name: string): string {
  const slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
  return `acp-${slug || 'agent'}`;
}

export function createAcpAgents(deps: AcpAgentsDeps) {
  const { settings } = deps;
  const all = (): Record<string, LocalAcpAgentConfig> => settings.get()[ACP_AGENTS_SETTING];
  const hooks = (): AcpHooks => {
    if (!deps.hooks) throw new StruktError('UNAVAILABLE', 'Local ACP agents run only in the app’s engine.');
    return deps.hooks;
  };
  const get = (id: string): LocalAcpAgentConfig => {
    const agent = all()[id];
    if (!agent) throw new StruktError('NOT_FOUND', `There is no local ACP agent called ${id}.`);
    return agent;
  };

  return {
    /** Every local agent by id. */
    list: all,

    /** Definitions for the experimental integrations: one per local agent. */
    defs(): ExperimentalProvider[] {
      if (!deps.hooks) return [];
      return Object.entries(all()).flatMap(([id, agent]) => {
        try {
          return [deps.hooks!.define(id, agent)];
        } catch {
          // A broken entry (edited by hand) is left out rather than breaking the list.
          return [];
        }
      });
    },

    /** Adds a local agent, off. Its key goes to the Keychain. Needs your confirmation. */
    async add(input: AddAcpAgentInput): Promise<{ id: string }> {
      const { key, confirmed, ...rest } = AddAcpAgentInput.parse(input);
      if (confirmed !== true)
        throw new StruktError('INVALID_INPUT', `Confirm first: Strukt will run ${rest.command} as an agent.`);
      if (key && !rest.keyEnv) throw new StruktError('INVALID_INPUT', 'Name the variable the key goes in.');
      const agents = all();
      if (Object.keys(agents).length >= MAX_ACP_AGENTS)
        throw new StruktError('CONFLICT', `Strukt keeps at most ${MAX_ACP_AGENTS} local ACP agents.`);
      const id = acpAgentId(rest.name);
      if (agents[id] || Object.values(agents).some((a) => a.name.toLowerCase() === rest.name.toLowerCase()))
        throw new StruktError(
          'CONFLICT',
          `An agent called ${rest.name} is already added. Pick another name.`,
        );
      const { command } = hooks().validate({ ...rest });
      const agent: LocalAcpAgentConfig = {
        name: rest.name,
        command,
        args: rest.args,
        stateDir: rest.stateDir,
        ...(rest.keyEnv ? { keyEnv: rest.keyEnv } : {}),
      };
      if (key) {
        if (!deps.secrets)
          throw new StruktError('UNAVAILABLE', 'Keys can only be saved from the app, where the Keychain is.');
        await deps.secrets.set(acpAgentSecret(id), key);
      }
      settings.set({ key: ACP_AGENTS_SETTING, value: { ...agents, [id]: agent } });
      return { id };
    },

    /** Turns a local agent off, forgets it and its key. */
    async remove(input: z.input<typeof AcpAgentIdInput>): Promise<{ removed: string }> {
      const { id } = AcpAgentIdInput.parse(input);
      get(id);
      deps.turnOff(id);
      const { [id]: _gone, ...rest } = all();
      settings.set({ key: ACP_AGENTS_SETTING, value: rest });
      await deps.secrets?.delete(acpAgentSecret(id)).catch(() => undefined);
      return { removed: id };
    },

    /** Starts the agent and reads what it says in `initialize`. Spends no tokens. */
    async check(input: z.input<typeof AcpAgentIdInput>): Promise<AcpCheckResult> {
      const { id } = AcpAgentIdInput.parse(input);
      return hooks().check(id, get(id));
    },

    /**
     * Opens Terminal with one of the agent's sign-in methods, outside the sandbox (D26.5, ADR
     * 0050). Needs your confirmation.
     */
    async signIn(input: AcpSignInInput): Promise<{ id: string; command: string }> {
      const { id, methodId, confirmed } = AcpSignInInput.parse(input);
      const agent = get(id);
      if (confirmed !== true)
        throw new StruktError(
          'INVALID_INPUT',
          `Confirm first: ${agent.name}’s sign-in runs in Terminal, outside Strukt’s sandbox.`,
        );
      const { command } = await hooks().signIn(id, agent, methodId);
      return { id, command };
    },
  };
}
export type AcpAgents = ReturnType<typeof createAcpAgents>;
