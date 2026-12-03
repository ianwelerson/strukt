/**
 * Experimental providers (ADR 0034): built in, but early, off by default and never checked on
 * release. Each one is a definition that builds its provider only when its switch is on. Off
 * means hidden and idle: nothing is built, registered, probed or started.
 */
import { StruktError } from '@strukt/shared';
import type { AgentCapabilities } from './agent';
import {
  isExperimental,
  type ProviderKind,
  type ProviderKinds,
  type ProviderManifest,
  type ProviderRegistry,
} from './registry';

export interface ExperimentalProvider<K extends ProviderKind = ProviderKind> {
  /** Its manifest: `stability: 'experimental'` and never `tested`. */
  manifest: ProviderManifest<K>;
  /**
   * What an agent can do, known before it is built: its card lists the gaps and where it may run
   * from these, while it is off.
   */
  capabilities?: AgentCapabilities;
  /**
   * What any other kind can't do yet, for its card, known before it is built. A code host's come
   * from its capabilities (`codeHostGaps`).
   */
  gaps?: readonly string[];
  /**
   * The setting that holds its address, when you give one (a self-managed server). Its card asks
   * for it with the key.
   */
  addressSetting?: string;
  /** Builds the provider. Called only when its switch turns on. */
  create(): ProviderKinds[K];
}

/** Checks a definition: experimental, not tested, and an agent's capabilities given. */
export function checkExperimental(def: ExperimentalProvider): void {
  const m = def.manifest;
  if (!isExperimental(m))
    throw new StruktError('INVALID_INPUT', `${m.displayName} isn't marked experimental.`);
  if (m.tested)
    throw new StruktError('INVALID_INPUT', `${m.displayName} is experimental, so it can't be marked tested.`);
  if (m.kind === 'agent' && !def.capabilities)
    throw new StruktError('INVALID_INPUT', `${m.displayName} needs its capabilities to be listed.`);
}

/**
 * Registers the experimental providers whose switch is on and removes the ones turned off. A
 * provider is built only as it is registered, so one that stays off never starts.
 */
export function syncExperimental(
  registry: ProviderRegistry,
  defs: readonly ExperimentalProvider[],
  isOn: (id: string) => boolean,
): { added: string[]; removed: string[] } {
  const added: string[] = [];
  const removed: string[] = [];
  for (const def of defs) {
    checkExperimental(def);
    const { kind, id } = def.manifest;
    const registered = Boolean(registry.manifest(kind, id));
    if (isOn(id) && !registered) {
      const provider = def.create();
      registry.register(def.manifest, provider as never);
      added.push(id);
    } else if (!isOn(id) && registered && registry.experimental(kind, id)) {
      registry.unregister(kind, id);
      removed.push(id);
    }
  }
  return { added, removed };
}
