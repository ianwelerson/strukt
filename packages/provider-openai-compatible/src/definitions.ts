/**
 * The text generators as experimental integrations (ADR 0034): each one is built and registered
 * only while its switch is on, so one that is off is never called.
 */
import type {
  ExperimentalProvider,
  Fetch,
  ModelPrice,
  SecretSource,
  SmallModelProvider,
} from '@strukt/providers';
import { GENERATOR_FLAVORS, GENERATOR_IDS, generatorKeySecret, type GeneratorId } from './flavors';
import { createTextGenerator, type GeneratorConfig } from './generator';

export interface GeneratorDeps {
  secrets: SecretSource;
  /** Your settings for one generator, read on each call. */
  config: (id: GeneratorId) => GeneratorConfig;
  price?: (model: string, provider?: string) => ModelPrice | undefined;
  fetch?: Fetch;
  /** Where a failed call goes: Claude's small model, while it is registered. */
  fallback?: () => SmallModelProvider | undefined;
}

export function generatorDefinitions(deps: GeneratorDeps): ExperimentalProvider<'small_model'>[] {
  return GENERATOR_IDS.map((id) => {
    const flavor = GENERATOR_FLAVORS[id];
    return {
      manifest: {
        kind: 'small_model',
        id,
        displayName: flavor.displayName,
        description: flavor.description,
        auth: flavor.needsKey ? 'api_key' : 'none',
        ...(flavor.takesKey ? { secret: generatorKeySecret(id) } : {}),
        tested: false,
        stability: 'experimental',
        // Settings › AI › Small calls reads its address from here. Empty: you give one.
        settings: {
          type: 'object',
          properties: {
            baseUrl: { type: 'string', title: 'Address', default: flavor.baseUrl },
            model: { type: 'string', title: 'Model' },
          },
        },
      },
      create() {
        return createTextGenerator({
          flavor,
          secrets: deps.secrets,
          config: () => deps.config(id),
          ...(deps.price ? { price: deps.price } : {}),
          ...(deps.fetch ? { fetch: deps.fetch } : {}),
          ...(deps.fallback ? { fallback: deps.fallback } : {}),
        });
      },
    };
  });
}
