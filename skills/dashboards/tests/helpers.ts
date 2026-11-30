// Test helpers: the page built as the skill ships it, loaded in jsdom with a fake Claude runtime
// whose connector answers from the acme-ops mock server. No real connector, no AI tokens.
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { DashboardSpecSchema, type DashboardSpec } from '@strukt/shared';
import { esbuild, pageOptions } from '../../shared/build.mjs';
import { pageHtml } from '../src/scripts/page';
import { emptyState, type LocalState } from '../src/scripts/state';
import type { McpError, ToolResult, WatchEvent } from '../src/page/runtime';

export { acmeSpec, callAcme } from '../../shared/tests/helpers';

const here = fileURLToPath(new URL('.', import.meta.url));
export const skillRoot = resolve(here, '..');

/** A spec as the skill parses it: defaults filled in. */
export const parseSpec = (json: unknown) => DashboardSpecSchema.parse(json) as DashboardSpec;

let built: string | null = null;
/** page.js, built once per test file the way build.mjs builds it. */
export async function pageScript(): Promise<string> {
  if (built) return built;
  const dir = mkdtempSync(join(os.tmpdir(), 'skill-page-'));
  await esbuild.build(pageOptions(join(skillRoot, 'src/page/main.tsx'), join(dir, 'page.js')));
  built = readFileSync(join(dir, 'page.js'), 'utf8');
  return built;
}

export const stateFor = (spec: DashboardSpec, connector = 'Acme Ops'): LocalState => ({
  ...emptyState(),
  connectors: Object.fromEntries(Object.values(spec.sources).map((s) => [s.server, connector])),
});

export const stamp = {
  skill: '0.1.0',
  engine: 'test',
  specPath: '.strukt/dashboards/x.json',
  specHash: 'h',
  builtAt: '2026-11-29T00:00:00.000Z',
};

/** A fake connector: each watched or called tool answers from `answer`. */
export function fakeMcp(
  answer: (tool: string, args: unknown) => ToolResult | McpError | Promise<ToolResult | McpError>,
) {
  const watches: {
    server: string;
    tool: string;
    input: unknown;
    handler: (e: WatchEvent) => void;
    stopped: boolean;
  }[] = [];
  const calls: { server: string; tool: string; input: unknown }[] = [];
  const deliver = async (w: (typeof watches)[number]) => {
    const a = await answer(w.tool, w.input);
    if (w.stopped) return;
    w.handler('code' in a ? { type: 'error', error: a } : { type: 'data', result: a });
  };
  return {
    watches,
    calls,
    mcp: {
      watchTool(server: string, tool: string, input: unknown, handler: (e: WatchEvent) => void) {
        const w = { server, tool, input, handler, stopped: false };
        watches.push(w);
        void deliver(w);
        return () => void (w.stopped = true);
      },
      async callTool(server: string, tool: string, input: unknown) {
        calls.push({ server, tool, input });
        const a = await answer(tool, input);
        if ('code' in a) throw Object.assign(new Error(a.message), a);
        return a;
      },
    },
    /** Sends a new answer to every live watch. */
    async push() {
      await Promise.all(watches.filter((w) => !w.stopped).map(deliver));
    },
  };
}

export interface Loaded {
  dom: JSDOM;
  doc: Document;
  text: () => string;
  settle: () => Promise<void>;
}

/** Loads a published page in jsdom: its HTML, then page.js, with a fake runtime (or none). */
export async function loadPage(
  specJson: unknown,
  runtime: Record<string, unknown> | null,
  { state, light = false }: { state?: LocalState; light?: boolean } = {},
): Promise<Loaded> {
  const spec = parseSpec(specJson);
  const html = pageHtml({ spec, state: state ?? stateFor(spec), build: stamp });
  const dom = new JSDOM(
    `<!doctype html><html><head></head><body>${html.replace('<script src="page.js"></script>', '')}</body></html>`,
    {
      runScripts: 'outside-only',
      pretendToBeVisual: true,
      url: 'https://example.claude.ai/artifact',
    },
  );
  const win = dom.window as unknown as { claude?: unknown; matchMedia: unknown };
  win.matchMedia = () => ({ matches: light, addEventListener() {} });
  if (runtime) win.claude = { use: async (name: string) => (name in runtime ? runtime[name] : null) };
  dom.window.eval(await pageScript());
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
  };
  await settle();
  // Only the page's content: the embedded JSON is data, not something it shows.
  const text = () => dom.window.document.getElementById('root')!.textContent ?? '';
  return { dom, doc: dom.window.document, text, settle };
}
