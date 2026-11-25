import type { ModelInfo, ModelPrice, ModelTier } from '@strukt/providers';

const ALL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/**
 * Claude's model families and what Strukt knows about each: its tier for automatic model choice
 * (ADR 0039), list prices in US dollars per million tokens (cache writes at 1.25 times input)
 * and its default effort. A new version of a family (`claude-opus-5-6`) that an account lists
 * takes these, so it is offered, priced and picked with no code change. Tune prices here.
 */
export const CLAUDE_FAMILIES: Record<
  string,
  {
    label: string;
    tier: ModelTier;
    price: ModelPrice;
    defaultEffort: 'medium' | 'high';
    onlyWhenListed?: boolean;
  }
> = {
  haiku: {
    label: 'Haiku',
    tier: 'small',
    price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    defaultEffort: 'medium',
  },
  sonnet: {
    label: 'Sonnet',
    tier: 'balanced',
    price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    defaultEffort: 'medium',
  },
  opus: {
    label: 'Opus',
    tier: 'frontier',
    price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
    defaultEffort: 'medium',
  },
  // Not every account has it: offered only when the account lists it.
  fable: {
    label: 'Fable',
    tier: 'flagship',
    price: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
    defaultEffort: 'medium',
    onlyWhenListed: true,
  },
};

/** `claude-<family>-<major>[-<minor>]`, without a date: `claude-opus-5-5`, `claude-fable-5`. */
const MODEL_ID = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?$/;

/** A Claude model from its id, when its family is known. */
export function claudeModel(id: string): ModelInfo | null {
  const m = MODEL_ID.exec(id);
  const family = m ? CLAUDE_FAMILIES[m[1]!] : undefined;
  if (!m || !family) return null;
  const version = Number(`${m[2]}.${m[3] ?? 0}`);
  return {
    id,
    label: `${family.label} ${m[3] ? `${m[2]}.${m[3]}` : m[2]}`,
    efforts: ALL_EFFORTS,
    defaultEffort: family.defaultEffort,
    contextWindow: 1_000_000,
    price: family.price,
    tier: family.tier,
    version,
    ...(family.onlyWhenListed ? { onlyWhenListed: true } : {}),
  };
}

const known = (id: string) => claudeModel(id)!;

/** The models Strukt offers before an account says which it has. Opus 5.5 is the default. */
export const CLAUDE_MODELS: ModelInfo[] = [
  { ...known('claude-opus-5-5'), default: true },
  known('claude-sonnet-5-5'),
  known('claude-haiku-5-5'),
  known('claude-fable-5-1'),
];

/** List prices by model id, for the models above. Newer ones carry their family's. */
export const CLAUDE_PRICES: Record<string, ModelPrice> = Object.fromEntries(
  CLAUDE_MODELS.map((m) => [m.id, m.price!]),
);

/** The price of any Claude model id Strukt can place in a family. */
export function claudePrice(id: string): ModelPrice | undefined {
  return CLAUDE_PRICES[id] ?? claudeModel(firstPartyModelId(id))?.price;
}

/**
 * The models an account can use, from the model ids it lists (`usable`): Strukt's own, plus any
 * newer version of a known family, keeping the newest per family. Null or an empty list means
 * not known: Strukt's own, without the ones offered only when listed. A list with none of them
 * is taken as not known too, so the picker never goes empty. When the default isn't usable, the
 * newest of the default's tier, else the first, becomes the default.
 */
export function usableModels(models: readonly ModelInfo[], usable: readonly string[] | null): ModelInfo[] {
  const fallback = () => models.filter((m) => !m.onlyWhenListed);
  if (!usable?.length) return fallback();
  const ids = new Set(usable.map(firstPartyModelId));
  const listed = (m: ModelInfo) => ids.has(m.id) || usable.some((u) => u.startsWith(`${m.id}-`));
  const found = [...models.filter(listed)];
  // A newer version of a family Strukt knows is learned; an older one is left out.
  const family = (id: string) => MODEL_ID.exec(id)?.[1] ?? id;
  const ours = (f: string) =>
    Math.max(0, ...models.filter((m) => family(m.id) === f).map((m) => m.version ?? 0));
  for (const id of ids) {
    const m = claudeModel(id);
    if (m && !found.some((f) => f.id === id) && (m.version ?? 0) > ours(family(id))) found.push(m);
  }
  // The newest version of each family.
  const newest = new Map<string, ModelInfo>();
  for (const m of found) {
    const f = family(m.id);
    const had = newest.get(f);
    if (!had || (m.version ?? 0) > (had.version ?? 0)) newest.set(f, m);
  }
  const kept = models
    .filter((m) => [...newest.values()].some((n) => n.id === m.id))
    .concat([...newest.values()].filter((n) => !models.some((m) => m.id === n.id)));
  if (!kept.some((m) => !m.onlyWhenListed)) return fallback();
  if (kept.some((m) => m.default)) return kept;
  const was = models.find((m) => m.default);
  const heir = kept.find((m) => m.tier && m.tier === was?.tier) ?? kept.find((m) => !m.onlyWhenListed)!;
  return kept.map((m) => ({ ...m, default: m.id === heir.id }));
}

/** The model for small calls: handovers, summaries, titles. */
export const SMALL_MODEL = 'claude-haiku-5-5';

/**
 * Bedrock names Claude's models with Anthropic's prefix (`anthropic.claude-opus-5-5`). A
 * cross-region inference profile adds a geography in front (`us.anthropic.`, `eu.anthropic.`,
 * `global.anthropic.`): set `STRUKT_BEDROCK_MODEL_PREFIX` where the account needs one.
 */
export const BEDROCK_MODEL_PREFIX = 'anthropic.';

/** Where a model id goes: the first-party API and Vertex take it as is, Bedrock with its prefix. */
export type ModelBackend =
  { kind: 'api_key' | 'claude_cli' | 'vertex' } | { kind: 'bedrock'; modelPrefix?: string };

/** The id a backend takes for one of Strukt's models (`claude-opus-5-5` on Bedrock: `anthropic.claude-opus-5-5`). */
export function backendModelId(id: string, backend: ModelBackend): string {
  if (backend.kind !== 'bedrock') return id;
  const bare = firstPartyModelId(id);
  return `${backend.modelPrefix || BEDROCK_MODEL_PREFIX}${bare}`;
}

/**
 * The first-party id for a backend's model id: `us.anthropic.claude-opus-5-5` and
 * `anthropic.claude-opus-5-5:0` both read `claude-opus-5-5`, so prices and the model picker
 * match whatever a backend reports.
 */
export function firstPartyModelId(id: string): string {
  const m = /^(?:[a-z]+\.)?anthropic\.(claude-[a-z0-9-]+?)(?:-v\d+)?(?::\d+)?$/.exec(id);
  return m ? m[1]! : id;
}
