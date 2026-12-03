/**
 * Experimental integrations (ADR 0034): the switches in Settings › Connections, and keeping the
 * registry in step with them. A provider is registered only while the master switch and its own
 * are on. Turning one on needs your confirmation, after the app named what isn't checked. The
 * registry's default agent and small model follow your setup (ADR 0034, amended).
 */
import {
  syncExperimental,
  type AgentCapabilities,
  type ExperimentalProvider,
  type ProviderKind,
  type ProviderRegistry,
} from '@strukt/providers';
import {
  agentGaps,
  agentPlaces,
  defaultAgentFor,
  smallModelFor,
  EXPERIMENTAL_PROVIDERS,
  EXPERIMENTAL_SWITCH,
  experimentalOn,
  placesLabel,
  StruktError,
  type AgentPlace,
} from '@strukt/shared';
import { z } from 'zod';
import type { createSettings } from './settings';

type Settings = ReturnType<typeof createSettings>;

export const SetExperimentalInput = z
  .object({
    /** The provider to switch. Left out: the master switch. */
    providerId: z.string().min(1).max(64).optional(),
    on: z.boolean(),
    /** Turning a provider on: you saw what isn't checked and said yes. */
    confirmed: z.boolean().optional(),
  })
  .strict();
export type SetExperimentalInput = z.input<typeof SetExperimentalInput>;

/** One experimental integration as its card shows it. */
export interface ExperimentalView {
  id: string;
  kind: ProviderKind;
  displayName: string;
  description: string | null;
  /** Its switch, and whether it is registered now (both switches on). */
  on: boolean;
  /** What it can't do yet, from its capabilities. */
  gaps: string[];
  /** Where it may run, for agents. */
  places: Record<AgentPlace, boolean> | null;
  runsIn: string | null;
  /** A local ACP command you added (D26.6): what it runs. Null for the built-in ones. */
  local: { command: string; args: string[]; stateDir: string; keyEnv: string | null } | null;
  /**
   * A tracker or code host that is on: whether you connected it, who it signs in as and what
   * connecting asks for. Null for other kinds, and while it is off.
   */
  connection: ExperimentalConnection | null;
  /** Its address and the setting that holds it, when it takes one (GitLab). Null otherwise. */
  address: { setting: string; value: string } | null;
  /**
   * A built-in agent that signs in with a key you save on its card (Codex, D25.6). The key goes to
   * the Keychain through `integrations.connect`, once the agent is on.
   */
  takesKey: boolean;
}

/** An experimental tracker's or code host's connection, as its card shows it. */
export interface ExperimentalConnection {
  state: 'connected' | 'not_connected' | 'needs_login' | 'error';
  /** Who it is signed in as. */
  account: string | null;
  error: string | null;
  /** Account details it asks for next to its key (Jira's site and email). Empty for most. */
  accountFields: { id: string; label: string; placeholder: string | null }[];
}

export interface ExperimentalState {
  /** The master switch. */
  enabled: boolean;
  integrations: ExperimentalView[];
}

export interface ExperimentalDeps {
  registry: ProviderRegistry;
  settings: Settings;
  /** The experimental providers this build has. Real builds have none until one ships. */
  defs: readonly ExperimentalProvider[];
  /** Local ACP commands you added (D26.6): more definitions, read again on every sync. */
  local?: {
    defs(): readonly ExperimentalProvider[];
    list(): Record<string, { command: string; args: readonly string[]; stateDir: string; keyEnv?: string }>;
  };
  /** A provider was removed from the registry: close what it runs. */
  onRemoved?: (id: string) => void;
  /** A registered experimental tracker's connection (Settings › Connections connects it). */
  connection?: (id: string) => ExperimentalConnection | null;
}

/** What a definition can do, for its gaps and places (agents only). */
const capsOf = (def: ExperimentalProvider): AgentCapabilities | null =>
  def.manifest.kind === 'agent' ? (def.capabilities ?? null) : null;

export function createExperimental(deps: ExperimentalDeps) {
  const { registry, settings } = deps;
  const allDefs = (): readonly ExperimentalProvider[] => [...deps.defs, ...(deps.local?.defs() ?? [])];
  const isOn = (id: string) => experimentalOn(settings.get(), id);

  /**
   * The registry's defaults follow your setup (ADR 0034, amended): the agent you chose
   * (`ai.provider`) while it is registered, else Claude. Small calls go to the text generator you
   * chose (`ai.smallCalls`) while it is on, else follow that agent: its own small model, else a
   * text generator, else Claude's.
   */
  function applyDefaults(): void {
    const agents = registry.list('agent').map((m) => ({
      id: m.id,
      displayName: m.displayName,
      connected: true,
      experimental: registry.experimental('agent', m.id),
      places: null,
    }));
    const pick = defaultAgentFor(agents, settings.get()['ai.provider']);
    if (pick.kind === 'agent') registry.setDefault('agent', pick.id);
    const agent = registry.defaultId('agent') ?? null;
    const small = smallModelFor(
      agent,
      registry.list('small_model').map((m) => ({ id: m.id, agent: m.agent ?? null, connected: true })),
    );
    // A text generator you chose in Settings › AI › Small calls wins while it is on (D24.3).
    const chosen = settings.get()['ai.smallCalls'];
    if (chosen && registry.manifest('small_model', chosen)) registry.setDefault('small_model', chosen);
    else if (small) registry.setDefault('small_model', small);
  }

  /** Registers the providers turned on and removes the ones turned off. */
  function sync(): { added: string[]; removed: string[] } {
    const defs = allDefs();
    const result = syncExperimental(registry, defs, isOn);
    // A local agent you removed has no definition any more: take it out too.
    const known = new Set(defs.map((d) => d.manifest.id));
    for (const m of registry.list('agent'))
      if (registry.experimental('agent', m.id) && !known.has(m.id) && m.id.startsWith('acp-')) {
        registry.unregister('agent', m.id);
        result.removed.push(m.id);
      }
    for (const id of result.removed) deps.onRemoved?.(id);
    applyDefaults();
    return result;
  }

  function list(): ExperimentalState {
    const s = settings.get();
    const local = deps.local?.list() ?? {};
    return {
      enabled: s[EXPERIMENTAL_SWITCH],
      integrations: allDefs().map((def) => {
        const caps = capsOf(def);
        return {
          id: def.manifest.id,
          kind: def.manifest.kind,
          displayName: def.manifest.displayName,
          description: def.manifest.description ?? null,
          on: isOn(def.manifest.id),
          gaps: caps ? agentGaps(caps) : [...(def.gaps ?? [])],
          places: caps ? agentPlaces(caps) : null,
          runsIn: caps ? placesLabel(caps) : null,
          takesKey: def.manifest.kind === 'agent' && Boolean(def.manifest.secret) && !local[def.manifest.id],
          local: local[def.manifest.id]
            ? {
                command: local[def.manifest.id]!.command,
                args: [...local[def.manifest.id]!.args],
                stateDir: local[def.manifest.id]!.stateDir,
                keyEnv: local[def.manifest.id]!.keyEnv ?? null,
              }
            : null,
          connection:
            (def.manifest.kind === 'tracker' || def.manifest.kind === 'code_host') && isOn(def.manifest.id)
              ? (deps.connection?.(def.manifest.id) ?? null)
              : null,
          address: def.addressSetting
            ? {
                setting: def.addressSetting,
                value: String((s as Record<string, unknown>)[def.addressSetting] ?? ''),
              }
            : null,
        };
      }),
    };
  }

  /**
   * Turns the master switch or one provider on or off. Turning the master switch off turns every
   * provider off, so turning it on again starts nothing you didn't confirm. Turning a provider on
   * also turns the master switch on.
   */
  function set(input: SetExperimentalInput): ExperimentalState {
    const { providerId, on, confirmed } = SetExperimentalInput.parse(input);
    const own = { ...settings.get()[EXPERIMENTAL_PROVIDERS] };
    if (providerId === undefined) {
      if (!on) settings.set({ key: EXPERIMENTAL_PROVIDERS, value: {} });
      settings.set({ key: EXPERIMENTAL_SWITCH, value: on });
      return list();
    }
    const def = allDefs().find((d) => d.manifest.id === providerId);
    if (!def)
      throw new StruktError('NOT_FOUND', `There is no experimental integration called ${providerId}.`);
    if (on && confirmed !== true)
      throw new StruktError(
        'INVALID_INPUT',
        `Confirm first: ${def.manifest.displayName} is experimental and not checked on release.`,
      );
    if (on) {
      own[providerId] = true;
      settings.set({ key: EXPERIMENTAL_PROVIDERS, value: own });
      settings.set({ key: EXPERIMENTAL_SWITCH, value: true });
    } else {
      delete own[providerId];
      settings.set({ key: EXPERIMENTAL_PROVIDERS, value: own });
    }
    return list();
  }

  // Keep the registry in step however a switch changes (here, `strukt settings set`, a reset).
  settings.onChange((key) => {
    if (key === EXPERIMENTAL_SWITCH && !settings.get()[EXPERIMENTAL_SWITCH]) {
      // Off turns them all off, so on again starts nothing you didn't confirm.
      if (Object.keys(settings.get()[EXPERIMENTAL_PROVIDERS]).length)
        settings.set({ key: EXPERIMENTAL_PROVIDERS, value: {} });
    }
    if (key === EXPERIMENTAL_SWITCH || key === EXPERIMENTAL_PROVIDERS || key === 'experimental.acpAgents')
      sync();
    else if (key === 'ai.provider' || key === 'ai.smallCalls') applyDefaults();
  });
  sync();

  return { list, set, sync };
}
export type Experimental = ReturnType<typeof createExperimental>;
