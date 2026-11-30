/**
 * The packaged renderer carries the user guide (docs/user/) inside its bundle, so Help works
 * offline and never fetches a page. Builds the renderer the way packaging does, into a temp folder.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';

const DOCS = fileURLToPath(new URL('../../../docs/user', import.meta.url));
const pages = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? pages(join(dir, d.name)) : d.name.endsWith('.md') ? [join(dir, d.name)] : [],
  );
/** The guides of products in a host app are other products', never in the app's Help (ADR 0071, 0077). */
const OTHER = [join(DOCS, 'orca'), join(DOCS, 'skills')];
const isOther = (f: string) => OTHER.some((d) => f.startsWith(`${d}/`));
const out = mkdtempSync(join(tmpdir(), 'strukt-renderer-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('the packaged renderer', () => {
  it('bundles every page of the user guide and the changelog', { timeout: 120_000 }, async () => {
    await build({
      configFile: fileURLToPath(new URL('../vite.renderer.config.ts', import.meta.url)),
      logLevel: 'silent',
      build: { outDir: out, emptyOutDir: true, sourcemap: false },
    });
    const js = readdirSync(join(out, 'assets'))
      .filter((f) => f.endsWith('.js'))
      .map((f) => readFileSync(join(out, 'assets', f), 'utf8'))
      .join('\n');
    const files = pages(DOCS).filter((f) => !isOther(f));
    expect(files.length).toBeGreaterThan(5);
    for (const file of OTHER.flatMap(pages)) {
      // A page's first paragraph is its own words: none of them may be in the bundle.
      const first = readFileSync(file, 'utf8')
        .split('\n')
        .find((l) => l && !l.startsWith('#') && !l.startsWith('<!--'))!;
      expect(js.includes(first), `${file} is in the renderer bundle`).toBe(false);
    }
    for (const file of files) {
      const title = /^# (.+)$/m.exec(readFileSync(file, 'utf8'))?.[1];
      expect(title, file).toBeTruthy();
      // Backticks come out escaped when the bundler keeps the page as a template string.
      const found = [`# ${title}`, `# ${title!.replace(/`/g, '\\`')}`].some((t) => js.includes(t));
      expect(found, `${file} is not in the renderer bundle`).toBe(true);
    }
    // What's new falls back to the CHANGELOG bundled with the build.
    const changelog = readFileSync(fileURLToPath(new URL('../../../CHANGELOG.md', import.meta.url)), 'utf8');
    expect(js).toContain(/^## .+$/m.exec(changelog)![0]);
  });
});
