/**
 * Writes a dashboard's page: index.html with the parsed spec, the connector map and the build
 * stamp embedded as JSON, next to the skill's page.js and page.css. The page never holds fetched
 * data or secrets: only what the spec file and the developer's connector choices say.
 */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DashboardSpec } from '@strukt/shared/dashboards/index';
import type { LocalState } from './state';

export interface BuildStamp {
  skill: string;
  engine: string;
  specPath: string;
  specHash: string;
  builtAt: string;
}

/** JSON safe inside a script tag: every `<` written as `<`. */
export const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The page's HTML: what the Artifact tool publishes. */
export function pageHtml({
  spec,
  state,
  build,
}: {
  spec: DashboardSpec;
  state: LocalState;
  build: BuildStamp;
}): string {
  const servers = new Set(Object.values(spec.sources).map((s) => s.server));
  const connectors = Object.fromEntries([...servers].map((s) => [s, state.connectors[s]!]));
  const envNames = new Set(
    [
      ...JSON.stringify(Object.values(spec.sources).map((s) => s.args ?? {})).matchAll(
        /env\.([A-Za-z0-9_-]{1,48})\./g,
      ),
    ].map((m) => m[1]!.toLowerCase()),
  );
  const env = Object.fromEntries([...envNames].map((n) => [n, state.env[n]!]));
  const data = { spec, connectors, ...(envNames.size ? { env } : {}), build };
  return [
    `<title>${escapeHtml(spec.title)}</title>`,
    '<link rel="stylesheet" href="page.css">',
    `<script type="application/json" id="strukt-page">${scriptJson(data)}</script>`,
    '<script type="application/json" id="claude-artifacts-manifest">{"permissions": []}</script>',
    '<div id="root"></div>',
    '<script src="page.js"></script>',
    '',
  ].join('\n');
}

/** Writes index.html and copies page.js and page.css into `out`; returns the three paths. */
export function writePage(out: string, assets: string, html: string) {
  mkdirSync(out, { recursive: true });
  const index = join(out, 'index.html');
  writeFileSync(index, html);
  const files: Record<string, string> = {};
  for (const f of ['page.js', 'page.css']) {
    copyFileSync(join(assets, f), join(out, f));
    files[f] = join(out, f);
  }
  return { index, files };
}
