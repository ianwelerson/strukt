/**
 * Draws the social share card (public/og.png, 1200×630) from the brand mark, the site's fonts,
 * colors and copy. Run `pnpm --filter @strukt/site og` after changing any of them.
 * It renders the HTML below in headless Chromium (Playwright's, from its browser cache), so the
 * result is the same on every run.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const out = join(here, '..', 'public', 'og.png');

const font = (pkg, file) =>
  readFileSync(join(dirname(require.resolve(`${pkg}/package.json`)), 'files', file)).toString('base64');
const sans = (weight) =>
  font('@fontsource/schibsted-grotesk', `schibsted-grotesk-latin-${weight}-normal.woff2`);
const mono = font('@fontsource/jetbrains-mono', 'jetbrains-mono-latin-400-normal.woff2');
const mark = readFileSync(require.resolve('@strukt/brand/mark.svg'), 'utf8');

// The site's own words: its headline and the first line of its description.
const HEADLINE = ['Give your agents', 'some structure.'];
const LINE = 'Open-source tooling for coding with AI agents.';
// What Strukt structures, as the home page lists it, drawn as the line the site runs along.
const STATIONS = ['Agents', 'Queue', 'Workflows', 'Memory', 'Production'];

const html = `<!doctype html>
<html><head><meta charset="utf-8" />
<style>
  @font-face { font-family: 'Schibsted Grotesk'; font-weight: 500; src: url(data:font/woff2;base64,${sans(500)}) format('woff2'); }
  @font-face { font-family: 'Schibsted Grotesk'; font-weight: 700; src: url(data:font/woff2;base64,${sans(700)}) format('woff2'); }
  @font-face { font-family: 'JetBrains Mono'; font-weight: 400; src: url(data:font/woff2;base64,${mono}) format('woff2'); }
  :root { --ink: #0e0f11; --tile: #15171a; --line: #26292e; --fg: #c6c9ce; --hi: #f1efe9; --lo: #9399a2; --amber: #f0b43c; }
  * { box-sizing: border-box; margin: 0; }
  html, body { width: 1200px; height: 630px; background: var(--ink); overflow: hidden; }
  body { position: relative; font-family: 'Schibsted Grotesk', sans-serif; color: var(--fg); padding: 72px 84px; }
  .grid { position: absolute; inset: 0; background-image: linear-gradient(var(--line) 1px, transparent 1px), linear-gradient(90deg, var(--line) 1px, transparent 1px); background-size: 42px 42px; opacity: .35; mask-image: radial-gradient(ellipse at 85% 10%, #000 0%, transparent 60%); }
  .brand { position: relative; display: flex; align-items: center; gap: 18px; font-weight: 700; font-size: 40px; color: var(--hi); letter-spacing: -0.5px; }
  .brand svg { width: 60px; height: 60px; }
  h1 { position: relative; margin-top: 64px; font-weight: 700; font-size: 84px; line-height: 1.02; letter-spacing: -2.4px; color: var(--hi); }
  h1 span { display: block; }
  h1 span + span { color: var(--amber); }
  p { position: relative; margin-top: 28px; font-weight: 500; font-size: 34px; line-height: 1.25; color: var(--fg); }
  .rail { position: absolute; left: 84px; right: 84px; bottom: 56px; height: 60px; }
  .rail::before { content: ''; position: absolute; left: 0; right: 0; top: 9px; height: 4px; border-radius: 2px; background: var(--amber); }
  .stops { position: absolute; inset: 0; display: flex; justify-content: space-between; }
  .stop { display: flex; flex-direction: column; align-items: center; gap: 10px; }
  .stop:first-child { align-items: flex-start; }
  .stop:last-child { align-items: flex-end; }
  .stn { flex: none; width: 22px; height: 22px; border-radius: 50%; background: var(--ink); border: 4px solid var(--amber); }
  .stop:first-child .stn, .stop:last-child .stn { background: var(--amber); }
  .stop b { font: 400 18px 'JetBrains Mono', monospace; letter-spacing: .6px; text-transform: uppercase; color: var(--lo); }
</style></head>
<body>
  <div class="grid"></div>
  <div class="brand">${mark}Strukt</div>
  <h1>${HEADLINE.map((l) => `<span>${l}</span>`).join('')}</h1>
  <p>${LINE}</p>
  <div class="rail"><div class="stops">${STATIONS.map((s) => `<div class="stop"><span class="stn"></span><b>${s}</b></div>`).join('')}</div></div>
</body></html>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: out, type: 'png' });
  console.log(`Wrote ${out}`);
} finally {
  await browser.close();
}
