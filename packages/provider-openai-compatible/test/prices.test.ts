import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallEnd, CallRecorder, CallStart, Fetch } from '@strukt/providers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUNDLED_PRICES, createPriceTable, parsePriceList, PRICE_LIST_URL } from '../src/index';

/** A few entries in the list's own shape. */
const LIST = {
  sample_spec: { input_cost_per_token: 0, output_cost_per_token: 0, mode: 'chat' },
  'gpt-5-mini': {
    input_cost_per_token: 2.5e-7,
    output_cost_per_token: 2e-6,
    cache_read_input_token_cost: 2.5e-8,
    litellm_provider: 'openai',
    mode: 'chat',
  },
  'gpt-new-mini': { input_cost_per_token: 1e-7, output_cost_per_token: 4e-7, mode: 'chat' },
  'ollama/llama3': { input_cost_per_token: 0, output_cost_per_token: 0, mode: 'chat' },
  'dall-e-3': { input_cost_per_pixel: 1e-6, mode: 'image_generation' },
  'text-embedding-3-small': { input_cost_per_token: 2e-8, output_cost_per_token: 0, mode: 'embedding' },
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'strukt-prices-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function fakeFetch(answer: (init?: RequestInit) => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, ...(init ? { init } : {}) });
    return answer(init);
  };
  return { fetch, calls };
}

const ok = () =>
  new Response(JSON.stringify(LIST), {
    status: 200,
    headers: { etag: '"v1"', 'content-type': 'application/json' },
  });

describe('the price list', () => {
  it('keeps text models per million tokens and leaves out the rest', () => {
    const rows = parsePriceList(LIST);
    expect(rows['gpt-5-mini']).toEqual([0.25, 2, 0.025, 0.25]);
    expect(rows['gpt-new-mini']).toEqual([0.1, 0.4, 0.1, 0.1]);
    expect(rows['sample_spec']).toBeUndefined();
    expect(rows['dall-e-3']).toBeUndefined();
    expect(rows['text-embedding-3-small']).toBeUndefined();
    expect(parsePriceList(null)).toEqual({});
  });
});

describe('the price table', () => {
  it('starts on the bundled prices, then fetches, keeps and reads the list', async () => {
    const file = join(dir, 'cache', 'prices.json');
    const f = fakeFetch(ok);
    const table = createPriceTable({ file, fetch: f.fetch });
    expect(table.info().source).toBe('bundled');
    expect(table.lookup('gpt-4o-mini')).toMatchObject({ input: BUNDLED_PRICES['gpt-4o-mini']![0] });
    expect(table.lookup('gpt-new-mini')).toBeUndefined();

    expect(await table.refresh()).toBe('fetched');
    expect(f.calls[0]!.url).toBe(PRICE_LIST_URL);
    expect(table.lookup('gpt-new-mini')).toEqual({
      input: 0.1,
      output: 0.4,
      cacheRead: 0.1,
      cacheWrite: 0.1,
    });
    // OpenRouter names models with their maker.
    expect(table.lookup('openai/gpt-5-mini', 'openrouter')).toMatchObject({ input: 0.25 });
    expect(table.lookup('llama3', 'ollama')).toMatchObject({ input: 0 });
    // Bundled prices still answer for what the list leaves out.
    expect(table.lookup('gpt-4o-mini')).toBeDefined();
    expect(table.lookup('no-such-model')).toBeUndefined();

    // Only the prices are kept, not the list.
    const kept = JSON.parse(readFileSync(file, 'utf8')) as { etag: string; prices: Record<string, unknown> };
    expect(kept.etag).toBe('"v1"');
    expect(Object.keys(kept.prices).sort()).toEqual(['gpt-5-mini', 'gpt-new-mini', 'ollama/llama3']);

    // A new run reads the kept copy without fetching.
    const again = createPriceTable({ file, fetch: f.fetch });
    expect(again.info()).toMatchObject({ source: 'list', models: 3 });
    expect(await again.refresh()).toBe('fresh');
    expect(f.calls).toHaveLength(1);
  });

  it('asks only for changes once a day', async () => {
    const file = join(dir, 'prices.json');
    let at = 1_000;
    const first = createPriceTable({ file, fetch: fakeFetch(ok).fetch, now: () => at });
    await first.refresh();
    at += 25 * 60 * 60_000;
    const f = fakeFetch(() => new Response(null, { status: 304 }));
    const table = createPriceTable({ file, fetch: f.fetch, now: () => at });
    expect(await table.refresh()).toBe('unchanged');
    expect(new Headers(f.calls[0]!.init?.headers).get('if-none-match')).toBe('"v1"');
    expect(table.info().fetchedAt).toBe(at);
    expect(table.lookup('gpt-new-mini')).toBeDefined();
  });

  it('fetches nothing offline or in low-bandwidth mode', async () => {
    for (const network of [
      { offline: true, lowBandwidth: false },
      { offline: false, lowBandwidth: true },
    ]) {
      const f = fakeFetch(ok);
      const table = createPriceTable({ file: null, fetch: f.fetch, network: () => network });
      expect(await table.refresh(true)).toBe('skipped');
      expect(f.calls).toHaveLength(0);
      expect(table.lookup('gpt-5-mini')).toBeDefined();
    }
  });

  it('keeps what it has when the list fails or is not a list, and shows the fetch in Activity', async () => {
    const started: CallStart[] = [];
    const ended: CallEnd[] = [];
    const calls: CallRecorder = {
      start: (c) => {
        started.push(c);
        return { id: 'c', firstByte: () => {}, end: (e) => ended.push(e) };
      },
    };
    const file = join(dir, 'prices.json');
    writeFileSync(file, 'not json');
    for (const answer of [
      () => new Response('oops', { status: 500 }),
      () => new Response('{"a":1}', { status: 200 }),
      () => {
        throw new TypeError('fetch failed');
      },
    ]) {
      const table = createPriceTable({ file, fetch: fakeFetch(answer).fetch, calls });
      expect(await table.refresh(true)).toBe('failed');
      expect(table.info().source).toBe('bundled');
    }
    expect(started[0]).toMatchObject({ kind: 'api', service: 'prices', name: 'GET price list' });
    expect(ended.map((e) => e.outcome)).toEqual(['error', 'error', 'error']);
  });

  it('runs one fetch at a time', async () => {
    const f = fakeFetch(ok);
    const table = createPriceTable({ file: null, fetch: f.fetch });
    await Promise.all([table.refresh(true), table.refresh(true)]);
    expect(f.calls).toHaveLength(1);
  });
});
