/**
 * Text generators for small calls (D24, ADR 0046): experimental small models of their own (no
 * agent) that answer titles, summaries and handovers. Each is turned on in Settings ›
 * Connections › Experimental integrations, then chosen and set up in Settings › AI › Small
 * calls: its address, its model (listed from the endpoint) and its key, which goes to the
 * Keychain and nowhere else.
 */
import {
  isExperimental,
  type ExperimentalProvider,
  type ModelPrice,
  type ProviderManifest,
  type ProviderRegistry,
  type SecretStore,
} from '@strukt/providers';
import { cleanBaseUrl, isLocalUrl, StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { createSettings } from './settings';

type Settings = ReturnType<typeof createSettings>;

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

export const GeneratorIdInput = z.object({ id: Id }).strict();

export const ConfigureGeneratorInput = z
  .object({
    id: Id,
    /** Its address. Empty goes back to the generator's own. */
    baseUrl: z.string().trim().max(500).optional(),
    /** The model, as the endpoint lists it. */
    model: z.string().trim().max(200).optional(),
    /** An API key. It goes to the Keychain and nowhere else. */
    key: z.string().trim().min(8).max(512).optional(),
    /** Forget the saved key. */
    forgetKey: z.boolean().optional(),
    /** Use it for small calls now. */
    use: z.boolean().optional(),
  })
  .strict();
export type ConfigureGeneratorInput = z.input<typeof ConfigureGeneratorInput>;

/** One text generator as Settings › AI › Small calls shows it. */
export interface GeneratorView {
  id: string;
  displayName: string;
  description: string | null;
  /** Its switch is on, so it is registered. */
  on: boolean;
  /** You chose it for small calls. */
  chosen: boolean;
  /** Small calls go to it now. */
  inUse: boolean;
  /** Your address, empty for its own. */
  baseUrl: string;
  /** Its own address, empty when you give one. */
  defaultBaseUrl: string;
  /** It runs on this Mac: no key, works offline, costs nothing. */
  local: boolean;
  model: string;
  /** It needs a key (unless it runs on this Mac). */
  needsKey: boolean;
  /** It takes a key. */
  takesKey: boolean;
  hasKey: boolean;
  /** The model's price per million tokens, or null when the price table doesn't know it. */
  price: ModelPrice | null;
}

export interface GeneratorsState {
  /** `ai.smallCalls`: empty follows the default agent. */
  smallCalls: string;
  /** The small model small calls use now, by id. */
  inUse: string | null;
  generators: GeneratorView[];
  /** Where the price table's prices come from. */
  prices: { source: 'list' | 'bundled'; fetchedAt: number | null } | null;
}

export interface GeneratorsDeps {
  registry: ProviderRegistry;
  settings: Settings;
  secrets?: SecretStore;
  defs: readonly ExperimentalProvider[];
  /** The price table's source, for the note under the price. */
  priceInfo?: () => { source: 'list' | 'bundled'; fetchedAt: number | null };
}

/** A text generator: an experimental small model that isn't an agent's own. */
export const isGenerator = (m: ProviderManifest): boolean =>
  m.kind === 'small_model' && isExperimental(m) && !m.agent;

/** The generator's own address, from its manifest's settings. */
function defaultUrl(m: ProviderManifest): string {
  const props = (m.settings as { properties?: Record<string, { default?: unknown }> } | undefined)
    ?.properties;
  const value = props?.baseUrl?.default;
  return typeof value === 'string' ? value : '';
}

export function createGenerators(deps: GeneratorsDeps) {
  const { registry, settings } = deps;
  const manifests = () => deps.defs.map((d) => d.manifest).filter(isGenerator);
  const configOf = (id: string) => settings.get()['ai.generators'][id] ?? {};

  function manifest(id: string): ProviderManifest {
    const m = manifests().find((x) => x.id === id);
    if (!m) throw new StruktError('NOT_FOUND', `There is no text generator called ${id}.`);
    return m;
  }

  async function view(m: ProviderManifest): Promise<GeneratorView> {
    const s = settings.get();
    const config = configOf(m.id);
    const provider = registry.find('small_model', m.id);
    const own = defaultUrl(m);
    const url = config.baseUrl || own;
    let hasKey = false;
    if (m.secret && deps.secrets) hasKey = Boolean(await deps.secrets.get(m.secret).catch(() => undefined));
    return {
      id: m.id,
      displayName: m.displayName,
      description: m.description ?? null,
      on: Boolean(provider),
      chosen: s['ai.smallCalls'] === m.id,
      inUse: Boolean(provider) && registry.defaultId('small_model') === m.id,
      baseUrl: config.baseUrl ?? '',
      defaultBaseUrl: own,
      local: Boolean(url) && isLocalUrl(url),
      model: config.model ?? '',
      needsKey: m.auth === 'api_key',
      takesKey: Boolean(m.secret),
      hasKey,
      price: provider?.price ?? null,
    };
  }

  return {
    async list(): Promise<GeneratorsState> {
      return {
        smallCalls: settings.get()['ai.smallCalls'],
        inUse: registry.defaultId('small_model') ?? null,
        generators: await Promise.all(manifests().map(view)),
        prices: deps.priceInfo?.() ?? null,
      };
    },

    /** The models a generator's endpoint lists. Free: no tokens are spent. */
    async models(input: z.input<typeof GeneratorIdInput>): Promise<{ models: string[] }> {
      const { id } = GeneratorIdInput.parse(input);
      const m = manifest(id);
      const provider = registry.find('small_model', id);
      if (!provider?.listModels)
        throw new StruktError(
          'CONFLICT',
          `${m.displayName} is off. Turn it on in Settings › Connections › Experimental integrations.`,
        );
      return { models: await provider.listModels() };
    },

    /** Saves a generator's address, model and key, and chooses it for small calls when asked. */
    async configure(input: ConfigureGeneratorInput): Promise<GeneratorView> {
      const { id, baseUrl, model, key, forgetKey, use } = ConfigureGeneratorInput.parse(input);
      const m = manifest(id);
      const next = { ...configOf(id) };
      if (baseUrl !== undefined) {
        if (!baseUrl) delete next.baseUrl;
        else {
          const clean = cleanBaseUrl(baseUrl);
          if (!clean)
            throw new StruktError(
              'INVALID_INPUT',
              'That address can’t be used. Use https, or plain http only on this Mac.',
            );
          next.baseUrl = clean;
        }
      }
      if (model !== undefined) {
        if (model) next.model = model;
        else delete next.model;
      }
      if (key !== undefined || forgetKey) {
        if (!m.secret) throw new StruktError('INVALID_INPUT', `${m.displayName} takes no key.`);
        if (!deps.secrets)
          throw new StruktError('UNAVAILABLE', 'Keys can only be saved from the app, where the Keychain is.');
        if (key !== undefined) await deps.secrets.set(m.secret, key);
        else await deps.secrets.delete(m.secret);
      }
      settings.set({ key: 'ai.generators', value: { ...settings.get()['ai.generators'], [id]: next } });
      if (use) {
        if (!registry.find('small_model', id))
          throw new StruktError(
            'CONFLICT',
            `${m.displayName} is off. Turn it on in Settings › Connections › Experimental integrations.`,
          );
        settings.set({ key: 'ai.smallCalls', value: id });
      }
      return view(m);
    },
  };
}
export type Generators = ReturnType<typeof createGenerators>;
