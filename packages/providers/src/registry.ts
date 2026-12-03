import { StruktError } from '@strukt/shared';
import type { AgentProvider, AgentStateFolders, SkillsTarget } from './agent';
import type { CmsProvider } from './cms';
import type { CodeHostProvider, RepoRef } from './code-host';
import type { NotificationProvider } from './notifications';
import type { SmallModelProvider } from './small-model';
import type { TrackerProvider } from './tracker';

/** Every kind with an interface. */
export interface ProviderKinds {
  agent: AgentProvider;
  small_model: SmallModelProvider;
  tracker: TrackerProvider;
  code_host: CodeHostProvider;
  notifications: NotificationProvider;
  cms: CmsProvider;
}
export type ProviderKind = keyof ProviderKinds;
export const PROVIDER_KINDS = [
  'agent',
  'small_model',
  'tracker',
  'code_host',
  'notifications',
  'cms',
] as const;

/**
 * How you connect a provider. `cli` reuses a login another tool already has (the GitHub CLI's
 * token), `device` is an OAuth device flow, `cloud` is a cloud account (Bedrock, Vertex).
 */
export type AuthMethod = 'api_key' | 'cloud' | 'oauth' | 'device' | 'cli' | 'none';

/** A small JSON Schema for a provider's settings; the settings form is rendered from it. */
export interface SettingsSchema {
  type: 'object';
  properties: Record<
    string,
    {
      type: 'string' | 'number' | 'boolean';
      title: string;
      description?: string;
      default?: string | number | boolean;
      enum?: readonly string[];
    }
  >;
  required?: readonly string[];
}

/**
 * How far a provider is along (ADR 0034). `experimental` ones are early, off by default and never
 * checked on release: they register only while their switch is on, become a kind's default only
 * when you choose one, and can't be `tested`.
 */
export type ProviderStability = 'stable' | 'experimental';

/** The account details a provider can ask for when you connect it with a key. */
export const ACCOUNT_FIELD_IDS = ['site', 'email'] as const;
export type AccountFieldId = (typeof ACCOUNT_FIELD_IDS)[number];

/** One account detail asked for next to a key: what it is and where it is kept. */
export interface AccountField {
  id: AccountFieldId;
  /** Its label in the connect dialog: "Site", "Email". */
  label: string;
  /** An example of what goes in it. */
  placeholder?: string;
  /** The Keychain name it is kept under. */
  secret: string;
}

export interface ProviderManifest<K extends ProviderKind = ProviderKind> {
  kind: K;
  id: string;
  displayName: string;
  /** What it does, from your side ("Assigned issues and their statuses"). */
  description?: string;
  /** The main way to connect it. */
  auth: AuthMethod;
  /** Other ways it can be connected, in the order they are offered. */
  authMethods?: readonly AuthMethod[];
  /** The secret it reads from the Keychain, when it takes one. */
  secret?: string;
  /**
   * Account details it needs next to its key (Jira's site and email). Connecting with a key asks
   * for each one and keeps it in the Keychain under its own name, so disconnecting forgets it too.
   */
  accountFields?: readonly AccountField[];
  /** Built in and passes the contract tests (the Tested badge). MCP-mapped ones are Community. */
  tested: boolean;
  /** Stable unless said otherwise. */
  stability?: ProviderStability;
  /**
   * The provider's version, shown in Setup and health (D19.2). Built-in providers ship with
   * Strukt and carry its version.
   */
  version?: string;
  /** What it runs on, with that version (`Agent SDK 0.3.318`), when that is separate. */
  runtime?: string;
  /** Its settings; the settings form is rendered from this. */
  settings?: SettingsSchema | Record<string, unknown>;
  /**
   * Small models only: the agent whose small model this is (`claude`). Left out for a text
   * generator of its own. Small calls follow the default agent (ADR 0034).
   */
  agent?: string;
  /** Agents only: its state folder, protected in the sandbox (D23.4). */
  agentState?: AgentStateFolders;
  /**
   * Agents only: where it reads skills (D23.5). Left out, it takes them as Claude does. An agent
   * without `capabilities.skills` gets none, whatever this says.
   */
  skills?: SkillsTarget;
}

/** Whether a manifest is experimental. */
export const isExperimental = (m: Pick<ProviderManifest, 'stability'>): boolean =>
  m.stability === 'experimental';

interface Entry<K extends ProviderKind> {
  manifest: ProviderManifest<K>;
  provider: ProviderKinds[K];
}

/**
 * Providers by kind. Several of one kind can be registered at once (Linear and a second
 * tracker side by side); the first one registered is the kind's default until another is chosen.
 */
export class ProviderRegistry {
  readonly #entries = new Map<ProviderKind, Map<string, Entry<ProviderKind>>>();
  readonly #defaults = new Map<ProviderKind, string>();

  register<K extends ProviderKind>(manifest: ProviderManifest<K>, provider: ProviderKinds[K]): this {
    if (manifest.id !== provider.id)
      throw new StruktError('INVALID_INPUT', `Manifest id ${manifest.id} does not match ${provider.id}.`);
    const byId = this.#entries.get(manifest.kind) ?? new Map();
    if (byId.has(manifest.id))
      throw new StruktError(
        'CONFLICT',
        `A ${manifest.kind} provider named ${manifest.id} is already set up.`,
      );
    const experimental = isExperimental(manifest);
    if (experimental && manifest.tested)
      throw new StruktError(
        'INVALID_INPUT',
        `${manifest.displayName} is experimental, so it can't be marked tested.`,
      );
    byId.set(manifest.id, { manifest, provider } as Entry<ProviderKind>);
    this.#entries.set(manifest.kind, byId);
    // Registering an experimental provider never makes it the default: only your choice does.
    if (!experimental && !this.#defaults.has(manifest.kind)) this.#defaults.set(manifest.kind, manifest.id);
    return this;
  }

  /** Removes a provider. The kind's default moves to the next one registered. */
  unregister(kind: ProviderKind, id: string): boolean {
    const byId = this.#entries.get(kind);
    if (!byId?.delete(id)) return false;
    if (this.#defaults.get(kind) === id) {
      const next = [...byId.values()].find((e) => !isExperimental(e.manifest));
      if (next) this.#defaults.set(kind, next.manifest.id);
      else this.#defaults.delete(kind);
    }
    return true;
  }

  /** Whether a registered provider is experimental. */
  experimental(kind: ProviderKind, id: string): boolean {
    const m = this.manifest(kind, id);
    return m ? isExperimental(m) : false;
  }

  /** The provider with this id, or the kind's default. */
  get<K extends ProviderKind>(kind: K, id?: string): ProviderKinds[K] {
    const found = this.find(kind, id);
    if (!found) {
      throw new StruktError(
        'NOT_FOUND',
        id ? `No ${kind} provider named ${id} is set up.` : `No ${kind} provider is set up.`,
      );
    }
    return found;
  }

  find<K extends ProviderKind>(kind: K, id?: string): ProviderKinds[K] | undefined {
    const key = id ?? this.#defaults.get(kind);
    if (!key) return undefined;
    return this.#entries.get(kind)?.get(key)?.provider as ProviderKinds[K] | undefined;
  }

  manifest<K extends ProviderKind>(kind: K, id: string): ProviderManifest<K> | undefined {
    return this.#entries.get(kind)?.get(id)?.manifest as ProviderManifest<K> | undefined;
  }

  /**
   * Makes a provider the kind's default. An experimental one only becomes the default this way,
   * because you chose it (ADR 0034, amended): registering one never does.
   */
  setDefault(kind: ProviderKind, id: string): void {
    const entry = this.#entries.get(kind)?.get(id);
    if (!entry) throw new StruktError('NOT_FOUND', `No ${kind} provider named ${id} is set up.`);
    this.#defaults.set(kind, id);
  }

  defaultId(kind: ProviderKind): string | undefined {
    return this.#defaults.get(kind);
  }

  list<K extends ProviderKind>(kind: K): ProviderManifest<K>[] {
    return [...(this.#entries.get(kind)?.values() ?? [])].map((e) => e.manifest as ProviderManifest<K>);
  }

  /** Every provider of a kind, in the order they were registered. */
  all<K extends ProviderKind>(kind: K): ProviderKinds[K][] {
    return [...(this.#entries.get(kind)?.values() ?? [])].map((e) => e.provider as ProviderKinds[K]);
  }

  /** Every manifest of every kind. */
  manifests(): ProviderManifest[] {
    return PROVIDER_KINDS.flatMap((k) => this.list(k) as ProviderManifest[]);
  }

  /** The code host a git remote points at, from the registered code host providers. */
  codeHostFor(remoteUrl: string | null | undefined): { provider: string; repo: RepoRef } | null {
    if (!remoteUrl) return null;
    for (const host of this.all('code_host')) {
      const repo = host.parseRemote(remoteUrl);
      if (repo) return { provider: host.id, repo };
    }
    return null;
  }
}
