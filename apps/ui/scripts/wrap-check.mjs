#!/usr/bin/env node
// Layout check: visits every screen of the UI on sample data and flags rows whose items should
// share one line but break onto two, short labels that wrap, text squeezed into a narrow column,
// content that overflows its box or the window, card action rows that don't line up across a
// grid, and "undefined" printed on screen.
//
//   pnpm --filter @strukt/ui dev --port 5317          (in another terminal)
//   pnpm --filter @strukt/ui check:wrap -- --url http://localhost:5317 [--out dir] [--widths 1440,1100,960] [--themes dark,light] [--only settings]
//
// On sample data Settings, the project config and most dialogs only say the engine isn't
// connected. For those, start the test engine (`pnpm --filter @strukt/ui exec tsx
// scripts/wrap-engine.mts 5318`) and add `--engine http://localhost:5318`.
//
// Prints one line per finding and exits 1 when there are any. With --out it also saves a
// screenshot of every screen. Uses the Chromium Playwright installs (npx playwright install chromium).
/* global document, window, getComputedStyle -- `audit` and `apply` run in the page. */
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .join(' ')
    .split('--')
    .filter(Boolean)
    .map((a) => {
      const [k, ...v] = a.trim().split(/\s+/);
      return [k, v.join(' ') || 'true'];
    }),
);
const URL = args.url ?? 'http://localhost:5317';
const OUT = args.out;
const WIDTHS = (args.widths ?? '1440,1100,960').split(',').map(Number);
const THEMES = (args.themes ?? 'dark').split(',');
const ONLY = args.only;
const ENGINE = args.engine;
// Sample data ids, or the test engine's project and space.
const IDS = ENGINE ? await (await fetch(`${ENGINE}/ids`)).json() : { projectId: 'web', spaceId: 'yearly' };
const HEIGHT = 860;

const LIGHT = {
  'editor.background': '#ffffff',
  'editor.foreground': '#3b3b3b',
  'sideBar.background': '#f8f8f8',
  'activityBar.background': '#f8f8f8',
  focusBorder: '#005fb8',
  'button.background': '#005fb8',
  'button.foreground': '#ffffff',
};

const SETTINGS = [
  'setup',
  'features',
  'general',
  'ai',
  'work',
  'prs',
  'review',
  'memory',
  'time',
  'travel',
  'prompts',
  'appearance',
  'editor',
  'connections',
  'projects',
  'advanced',
  'about',
];
const PROJECT_CONFIG_TABS = [
  'repository',
  'items',
  'envs',
  'refs',
  'space',
  'workflow',
  'ai',
  'pr',
  'editor',
  'repo',
  'manage',
];
const DIALOGS = [
  { kind: 'addProject' },
  { kind: 'createProject' },
  { kind: 'setup' },
  { kind: 'aiSignIn' },
  { kind: 'newSpace' },
  { kind: 'importVsCode' },
  { kind: 'queue', mode: 'brief' },
  { kind: 'queue', mode: 'item' },
  { kind: 'openPr', spaceId: IDS.spaceId },
  { kind: 'markReady', spaceId: IDS.spaceId },
  { kind: 'push', spaceId: IDS.spaceId, update: false },
  { kind: 'confirmRequirement', spaceId: IDS.spaceId, requirement: 'preview' },
  { kind: 'installBrowser' },
  { kind: 'whatsNew', version: '0.9.0', notes: null },
  { kind: 'uploadEvidence', spaceId: IDS.spaceId },
  { kind: 'createTicket', spaceId: IDS.spaceId },
];

/** Every screen: a name and the store calls that open it. Tabs inside a screen are clicked too. */
function screens() {
  const list = [];
  const view = (v, extra) => ({ name: v, set: { go: { view: v }, ...extra } });
  list.push({ name: 'home-chat', set: { go: { view: 'home' }, homeTab: 'chat' } });
  list.push({ name: 'home-overview', set: { go: { view: 'home' }, homeTab: 'overview' } });
  list.push({ name: 'home-dashboards', set: { go: { view: 'home' }, homeTab: 'dashboards' } });
  for (const v of ['work', 'reviews', 'activity', 'skills', 'mcp', 'help'])
    list.push({ ...view(v), tabs: true });
  for (const s of SETTINGS)
    list.push({ name: `settings-${s}`, set: { go: { view: 'settings' }, section: s } });
  for (const t of PROJECT_CONFIG_TABS)
    list.push({
      name: `settings-project-${t}`,
      set: { go: { view: 'settings' }, section: 'projects', settingsProject: IDS.projectId, projectTab: t },
    });
  for (const t of ['overview', 'chat', 'dashboards', 'connections'])
    list.push({ name: `project-${t}`, set: { go: { project: IDS.projectId, tab: t } } });
  list.push({ name: 'space-ai', set: { go: { space: IDS.spaceId }, mode: 'ai' } });
  list.push({ name: 'space-editor', set: { go: { space: IDS.spaceId }, mode: 'editor' } });
  list.push({ name: 'space-overview', set: { go: { space: IDS.spaceId }, overview: true } });
  list.push({ name: 'space-ai-nopanel', set: { go: { space: IDS.spaceId }, mode: 'ai', panelHidden: true } });
  list.push({ name: 'rail-work', set: { go: { view: 'work' }, rail: true } });
  list.push({ name: 'rail-space', set: { go: { space: IDS.spaceId }, mode: 'ai', rail: true } });
  list.push({ name: 'switcher', set: { go: { view: 'work' }, switcher: true } });
  for (const d of DIALOGS)
    list.push({
      name: `dialog-${d.kind}${d.mode ? `-${d.mode}` : ''}`,
      set: { go: { view: 'work' }, dialog: d },
    });
  return ONLY ? list.filter((s) => s.name.includes(ONLY)) : list;
}

/** Runs in the page: puts the store in a screen's state. */
async function apply(set) {
  const { useUi } = await import('/src/store.ts');
  const ui = useUi.getState();
  ui.openDialog(null);
  ui.setSwitcher(false);
  ui.setSettingsProject(null);
  ui.setSettingsProjectTab(set.projectTab ?? null);
  ui.go(set.go);
  if (set.homeTab) ui.setHomeTab(set.homeTab);
  if (set.section) useUi.getState().setSettingsSection(set.section);
  if (set.settingsProject) useUi.getState().setSettingsProject(set.settingsProject);
  if (set.mode) {
    const { useWorkspace } = await import('/src/data/workspace.ts');
    await useWorkspace.getState().setMode(set.go.space, set.mode);
  }
  if ('space' in set.go) useUi.getState().setOverview(set.go.space, Boolean(set.overview));
  if (Boolean(set.panelHidden) !== useUi.getState().panelHidden) useUi.getState().togglePanel();
  const key = 'view' in set.go ? set.go.view : 'project' in set.go ? 'project' : 'space';
  const mode = useUi.getState().sidebar[key] ?? 'expanded';
  if ((set.rail ? 'rail' : 'expanded') !== mode) useUi.getState().toggleSidebar();
  if (set.switcher) useUi.getState().setSwitcher(true);
  if (set.dialog) useUi.getState().openDialog(set.dialog);
}

/** Runs in the page: returns every layout finding on the current screen. */
function audit() {
  const out = [];
  const vw = document.documentElement.clientWidth;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  };
  const inFlow = (el) => !['absolute', 'fixed'].includes(getComputedStyle(el).position);
  const name = (el) => {
    const parts = [];
    for (let n = el; n && n !== document.body && parts.length < 3; n = n.parentElement) {
      const cls = [...n.classList]
        .map((c) => c.replace(/^_([A-Za-z0-9-]+)_[a-z0-9]{5}_\d+$/, '$1'))
        .join('.');
      parts.unshift(`${n.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`);
    }
    return parts.join(' > ');
  };
  // Boxes that scroll sideways by design: the Work board, tab strips, charts, code.
  const SCROLL_OK =
    /(board|tabs|tabStrip|pnav|phases|srcs|truncate|scroll|flow|chart|plot|diff|code|term|log)/i;
  const text = (el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50);
  // Content that scrolls sideways on purpose (code, diffs, terminals, the editor) is skipped.
  const skip = (el) =>
    el.closest(
      'pre, code, textarea, .monaco-editor, [data-wrap-ok], [role="log"], .xterm, [class*="srOnly"]',
    );

  // A dialog or the switcher is checked on its own, not the screen behind it.
  const layers = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')].filter(visible);
  const root = layers.at(-1) ?? document.body;
  for (const el of root.querySelectorAll('*')) {
    if (!visible(el) || skip(el)) continue;
    const cs = getComputedStyle(el);
    // 1. A flex row whose items sit on more than one line.
    if (cs.display.endsWith('flex') && cs.flexDirection.startsWith('row') && cs.flexWrap !== 'nowrap') {
      const kids = [...el.children].filter((k) => visible(k) && inFlow(k));
      if (kids.length >= 2) {
        let lines = 1;
        let bottom = kids[0].getBoundingClientRect().bottom;
        for (const k of kids.slice(1)) {
          const r = k.getBoundingClientRect();
          if (r.top >= bottom - 2) {
            lines++;
            bottom = r.bottom;
          } else bottom = Math.max(bottom, r.bottom);
        }
        if (lines > 1) out.push({ kind: 'row-wraps', at: name(el), text: text(el), lines });
      }
    }
    // 2. A short label (button, pill, title) whose own text breaks onto two lines.
    const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
    if (own.length && cs.whiteSpace !== 'nowrap' && cs.whiteSpace !== 'pre') {
      const t = own
        .map((n) => n.textContent)
        .join('')
        .trim();
      // Text alone in its block may wrap like a paragraph; a label on a row with other items may not.
      const parent = el.parentElement;
      const pcs = parent ? getComputedStyle(parent) : null;
      // A sentence may wrap beside its button; a name or a button's label may not.
      const sentence = /[.?!]$/.test(
        own
          .map((n) => n.textContent)
          .join('')
          .trim(),
      );
      const looksLikeButton =
        ['BUTTON', 'A', 'LABEL'].includes(el.tagName) &&
        (cs.borderTopWidth !== '0px' || cs.backgroundColor !== 'rgba(0, 0, 0, 0)');
      const onRow =
        looksLikeButton ||
        el.getAttribute('role') === 'tab' ||
        (pcs?.display.endsWith('flex') &&
          pcs.flexDirection.startsWith('row') &&
          [...parent.children].filter(visible).length > 1);
      if (onRow && !sentence && t.length > 0 && t.length <= 40) {
        const range = document.createRange();
        const tops = new Set();
        for (const n of own) {
          range.selectNodeContents(n);
          for (const r of range.getClientRects()) if (r.width > 1) tops.add(Math.round(r.top / 4));
        }
        if (tops.size > 1) out.push({ kind: 'label-wraps', at: name(el), text: t.slice(0, 50) });
      }
    }
    // 3. Content wider than its box (not a scroller, not an ellipsis).
    const ox = cs.overflowX;
    // Small marks (dots, avatars with a badge) poke out on purpose.
    if (
      el.scrollWidth > el.clientWidth + 4 &&
      el.clientWidth >= 32 &&
      text(el) &&
      !['auto', 'scroll'].includes(ox) &&
      cs.textOverflow !== 'ellipsis' &&
      !['INPUT', 'SELECT', 'svg'].includes(el.tagName)
    ) {
      // Only report the innermost box: skip when a child overflows the same way, or bleeds out
      // on purpose with a negative margin (a hover background wider than the row).
      const childOverflows = [...el.children].some(
        (c) =>
          (c.scrollWidth > c.clientWidth + 2 && getComputedStyle(c).overflowX !== 'auto') ||
          parseFloat(getComputedStyle(c).marginRight) < 0,
      );
      if (!childOverflows)
        out.push({ kind: 'overflow', at: name(el), text: text(el), by: el.scrollWidth - el.clientWidth });
    }
    // 4. Off the right edge of the window.
    const r = el.getBoundingClientRect();
    const scrolled = () => {
      for (let n = el.parentElement; n && n !== document.body; n = n.parentElement)
        if (getComputedStyle(n).overflowX !== 'visible') return true;
      return false;
    };
    if (r.right > vw + 1 && r.left < vw && inFlow(el) && !scrolled()) {
      const parent = el.parentElement;
      if (!parent || parent.getBoundingClientRect().right <= vw + 1)
        out.push({ kind: 'off-screen', at: name(el), text: text(el), by: Math.round(r.right - vw) });
    }
    // 6. Text squeezed into a narrow column, a few words per line.
    if (own.length && r.width < 90) {
      const t = own
        .map((n) => n.textContent)
        .join('')
        .trim();
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
      if (t.length >= 20 && r.height > lh * 3.5)
        out.push({ kind: 'squeezed', at: name(el), text: t.slice(0, 50), by: Math.round(r.width) });
    }
    // 7. A box that scrolls or clips sideways when it shouldn't (boards and tab strips may).
    if (
      ['auto', 'scroll', 'hidden', 'clip'].includes(ox) &&
      el.scrollWidth > el.clientWidth + 3 &&
      el.clientWidth >= 32 &&
      cs.textOverflow !== 'ellipsis' &&
      !SCROLL_OK.test(el.className) &&
      [...el.children].some(
        (c) => visible(c) && c.getBoundingClientRect().right > el.getBoundingClientRect().right + 3,
      )
    )
      out.push({ kind: 'clipped', at: name(el), text: text(el), by: el.scrollWidth - el.clientWidth });
    // 5. Cards side by side in a grid whose last rows (their actions) don't line up.
    if (cs.display === 'grid') {
      const cards = [...el.children].filter(visible);
      const byRow = new Map();
      for (const c of cards) {
        const top = Math.round(c.getBoundingClientRect().top);
        byRow.set(top, [...(byRow.get(top) ?? []), c]);
      }
      for (const row of byRow.values()) {
        if (row.length < 2) continue;
        // Cards: same width, a border, a few parts each, and a last row with actions in it.
        const widths = row.map((c) => c.getBoundingClientRect().width);
        if (Math.max(...widths) - Math.min(...widths) > 2) continue;
        if (row.some((c) => c.childElementCount < 2 || getComputedStyle(c).borderTopWidth === '0px'))
          continue;
        const lasts = row.map((c) => c.lastElementChild).filter((l) => l && visible(l));
        if (lasts.length !== row.length || lasts.some((l) => !l.querySelector('button, a[href]'))) continue;
        const bottoms = lasts.map((l) => Math.round(l.getBoundingClientRect().bottom));
        if (Math.max(...bottoms) - Math.min(...bottoms) > 2)
          out.push({ kind: 'actions-misaligned', at: name(row[0]), text: text(lasts[0]) });
      }
    }
  }
  // A value that never arrived, printed as text.
  if (/\bundefined\b/.test(root.innerText ?? ''))
    out.push({ kind: 'undefined', at: 'text', text: 'undefined' });
  // Keep one finding per kind and place.
  const seen = new Set();
  return out.filter((f) => {
    const k = `${f.kind}|${f.at}|${f.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const browser = await chromium.launch();
let total = 0;
for (const theme of THEMES) {
  for (const width of WIDTHS) {
    const page = await browser.newPage({ viewport: { width, height: HEIGHT } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    if (ENGINE)
      await page.addInitScript((engine) => {
        const call =
          (kind) =>
          async (...args) => {
            const r = await fetch(engine, { method: 'POST', body: JSON.stringify({ kind, args }) });
            const j = await r.json();
            if (!j.ok) throw new Error(j.error);
            return j.out;
          };
        const local = {
          platform: 'darwin',
          versions: { electron: '0', chrome: '0' },
          engineStatus: async () => 'connected',
          launchRoute: async () => null,
          setBadge: () => {},
        };
        window.strukt = new Proxy(local, {
          get: (t, k) =>
            k in t ? t[k] : typeof k === 'string' && /^on[A-Z]/.test(k) ? () => () => {} : call(k),
        });
      }, ENGINE);
    await page.goto(URL);
    await page.waitForTimeout(1500);
    if (theme === 'light')
      await page.evaluate(async (colors) => {
        const m = await import('/src/editorTheme.ts');
        m.applyEditorTheme({ colors });
      }, LIGHT);
    for (const screen of screens()) {
      const states = [[screen.name, null]];
      await page.evaluate(apply, screen.set);
      await page.waitForTimeout(350);
      // The project config opens on Repository once mounted: click the tab asked for.
      if (screen.set.projectTab) {
        await page
          .locator(`[role="tab"][data-tab="${screen.set.projectTab}"]`)
          .click()
          .catch(() => {});
        await page.waitForTimeout(300);
      }
      if (screen.tabs) {
        const tabs = await page.locator('main [role="tab"]').allTextContents();
        for (const [i, t] of tabs.entries())
          if (i > 0) states.push([`${screen.name}-${t.trim().toLowerCase().replace(/\W+/g, '-')}`, i]);
      }
      for (const [label, tab] of states) {
        if (tab !== null) {
          await page
            .locator('main [role="tab"]')
            .nth(tab)
            .click()
            .catch(() => {});
          await page.waitForTimeout(300);
        }
        const found = await page.evaluate(audit);
        if (OUT) {
          mkdirSync(OUT, { recursive: true });
          await page.screenshot({ path: `${OUT}/${theme}-${width}-${label}.png` });
        }
        for (const f of found) {
          total++;
          console.log(
            `${width} ${theme} ${label}  ${f.kind}  ${f.at}  "${f.text}"${f.by ? ` +${f.by}px` : ''}`,
          );
        }
      }
    }
    if (errors.length) console.log(`${width} ${theme} page errors: ${errors.slice(0, 3).join(' | ')}`);
    await page.close();
  }
}
await browser.close();
console.log(`${total} finding(s)`);
process.exit(total ? 1 : 0);
