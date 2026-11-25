/**
 * The price table for models other than Claude (D24.4, ADR 0046). Prices per million tokens come
 * from a public price list under the MIT licence (LiteLLM's model price list), fetched while a
 * text generator is on and kept in the data folder. Offline or in low-bandwidth mode nothing is
 * fetched and the kept copy, or the small bundled one, is used. Costs from it are estimates.
 * A model the table doesn't know has no price: its tokens still count, and it shows
 * "Unknown price", never a guess. Models on this Mac cost nothing (the generator says so).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { trackCall, type CallRecorder, type Fetch, type ModelPrice } from '@strukt/providers';
import { z } from 'zod';

/** The list: LiteLLM's model prices, MIT licence (Copyright (c) 2023 Berri AI). */
export const PRICE_LIST_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

/** A day: the list changes a few times a week, and a conditional request costs a few bytes. */
const MAX_AGE_MS = 24 * 60 * 60_000;
/** The list is about 4 MB (200 KB compressed). Anything far larger isn't the list. */
const MAX_BYTES = 32 * 1024 * 1024;

/** Input, output, cache read and cache write, in dollars per million tokens. */
type Row = [number, number, number, number];

/**
 * The bundled fallback: a few small models people pick for small calls, from the same list on
 * 10 November 2026. Used until the first fetch, and when the list can't be read.
 */
export const BUNDLED_PRICES: Readonly<Record<string, Row>> = {
  'gpt-4o-mini': [0.15, 0.6, 0.075, 0.15],
  'gpt-4.1-mini': [0.4, 1.6, 0.1, 0.4],
  'gpt-4.1-nano': [0.1, 0.4, 0.025, 0.1],
  'gpt-5-mini': [0.25, 2, 0.025, 0.25],
  'gpt-5-nano': [0.05, 0.4, 0.005, 0.05],
};
const BUNDLED_AT = '2026-11-10';

/** What the data folder keeps: only the prices, not the whole list. */
const Kept = z.object({
  v: z.literal(1),
  etag: z.string().max(512).nullable(),
  fetchedAt: z.number(),
  prices: z.record(z.string(), z.tuple([z.number(), z.number(), z.number(), z.number()])),
});
type Kept = z.infer<typeof Kept>;

const perMillion = (perToken: number) => Math.round(perToken * 1e6 * 1e6) / 1e6;
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
/** Modes of text models. Image, audio, embedding and the rest are left out. */
const TEXT_MODES = new Set(['chat', 'completion', 'responses', undefined]);

/** The prices in the list, per million tokens. Entries that aren't text models are left out. */
export function parsePriceList(list: unknown): Record<string, Row> {
  const out: Record<string, Row> = {};
  if (!list || typeof list !== 'object') return out;
  for (const [model, raw] of Object.entries(list as Record<string, unknown>)) {
    if (model === 'sample_spec' || !raw || typeof raw !== 'object') continue;
    const e = raw as Record<string, unknown>;
    if (!TEXT_MODES.has(e.mode as string | undefined)) continue;
    const input = num(e.input_cost_per_token);
    const output = num(e.output_cost_per_token);
    if (input === undefined || output === undefined) continue;
    const cacheRead = num(e.cache_read_input_token_cost) ?? input;
    const cacheWrite = num(e.cache_creation_input_token_cost) ?? input;
    out[model] = [perMillion(input), perMillion(output), perMillion(cacheRead), perMillion(cacheWrite)];
  }
  return out;
}

export interface PriceTableOptions {
  /** Where the fetched prices are kept (`<data>/cache/prices.json`). Null keeps them in memory. */
  file: string | null;
  url?: string;
  fetch?: Fetch;
  /** Offline and low-bandwidth mode: nothing is fetched in either. */
  network?: () => { offline: boolean; lowBandwidth: boolean };
  /** Where the fetch shows in Activity. */
  calls?: CallRecorder;
  now?: () => number;
}

export type RefreshOutcome = 'fetched' | 'unchanged' | 'fresh' | 'skipped' | 'failed';

export interface PriceTableInfo {
  source: 'list' | 'bundled';
  /** When the list was last read, or null when only the bundled prices are known. */
  fetchedAt: number | null;
  models: number;
  /** The bundled prices' day, for the bundled source. */
  bundledAt: string;
}

export interface PriceTable {
  /**
   * A model's price, or undefined when the list doesn't know it. `provider` is the list's name
   * for the service (`openai`), tried first as `<provider>/<model>`. A model named with its maker
   * (`openai/gpt-4o-mini`, as OpenRouter names them) is also tried without it.
   */
  lookup(model: string, provider?: string): ModelPrice | undefined;
  /** Reads the list when it is older than a day (or always, with `force`). Never throws. */
  refresh(force?: boolean): Promise<RefreshOutcome>;
  info(): PriceTableInfo;
}

export function createPriceTable(options: PriceTableOptions): PriceTable {
  const now = options.now ?? Date.now;
  let kept: Kept | null = read(options.file);
  let running: Promise<RefreshOutcome> | null = null;

  const rows = () => kept?.prices ?? BUNDLED_PRICES;

  function lookup(model: string, provider?: string): ModelPrice | undefined {
    const table = rows();
    const bare = model.includes('/') ? model.slice(model.lastIndexOf('/') + 1) : null;
    const names = [
      ...(provider ? [`${provider}/${model}`] : []),
      model,
      model.toLowerCase(),
      ...(bare ? [bare, bare.toLowerCase()] : []),
    ];
    for (const name of names) {
      const row = table[name] ?? (kept ? BUNDLED_PRICES[name] : undefined);
      if (row) return { input: row[0], output: row[1], cacheRead: row[2], cacheWrite: row[3] };
    }
    return undefined;
  }

  async function fetchList(): Promise<RefreshOutcome> {
    const net = options.network?.();
    if (net?.offline || net?.lowBandwidth) return 'skipped';
    const doFetch = options.fetch ?? (globalThis.fetch as Fetch);
    try {
      return await trackCall(
        options.calls,
        { kind: 'api', service: 'prices', name: 'GET price list', purpose: 'strukt' },
        async () => {
          const response = await doFetch(options.url ?? PRICE_LIST_URL, {
            headers: kept?.etag ? { 'if-none-match': kept.etag } : {},
            signal: AbortSignal.timeout(30_000),
          });
          if (response.status === 304 && kept) {
            const next: Kept = { ...kept, fetchedAt: now() };
            kept = next;
            write(options.file, next);
            return 'unchanged' as const;
          }
          if (!response.ok) throw new Error(`The price list answered ${response.status}.`);
          if (Number(response.headers.get('content-length') ?? 0) > MAX_BYTES)
            throw new Error('The price list is larger than expected.');
          const text = await response.text();
          if (text.length > MAX_BYTES) throw new Error('The price list is larger than expected.');
          const prices = parsePriceList(JSON.parse(text));
          if (!Object.keys(prices).length) throw new Error('The price list had no prices.');
          const next: Kept = { v: 1, etag: response.headers.get('etag'), fetchedAt: now(), prices };
          kept = next;
          write(options.file, next);
          return 'fetched' as const;
        },
      );
    } catch {
      // Kept prices, or the bundled ones, stay in use. Activity has the failed call.
      return 'failed';
    }
  }

  return {
    lookup,
    refresh(force = false) {
      if (!force && kept && now() - kept.fetchedAt < MAX_AGE_MS) return Promise.resolve('fresh');
      running ??= fetchList().finally(() => {
        running = null;
      });
      return running;
    },
    info: () => ({
      source: kept ? 'list' : 'bundled',
      fetchedAt: kept?.fetchedAt ?? null,
      models: Object.keys(rows()).length,
      bundledAt: BUNDLED_AT,
    }),
  };
}

function read(file: string | null): Kept | null {
  if (!file) return null;
  try {
    const parsed = Kept.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function write(file: string | null, kept: Kept): void {
  if (!file) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(kept));
    renameSync(tmp, file);
  } catch {
    // Kept in memory for this run; the next run fetches again.
  }
}
