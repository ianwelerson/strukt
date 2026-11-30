/**
 * The page's start: read what the skill embedded (the parsed spec, the connector map and the
 * build stamp), follow the viewer's light or dark theme, render at once, then light up live data
 * when Claude's runtime answers. Capabilities are asked lazily: each connector's consent comes
 * with its first call, never before the first paint.
 */
import type { ReadOutcome } from '@strukt/core/dashboards/read';
import { createRoot } from 'react-dom/client';
import '@strukt/ui-kit/tokens.css';
import './page.css';
import { applyTokens, tokensFromVsCodeTheme } from '@strukt/ui-kit/theme/bridge';
import { LIGHT_VSCODE_THEME } from '@strukt/ui-kit/theme/light';
import { DARK_TOKENS } from '@strukt/ui-kit/theme/tokens';
import { runPatternInWorker } from '@strukt/skills-shared/pattern-worker';
import { App, effectiveVars } from './App';
import { createLive, type Live, type LiveSnapshot, type PageData } from './live';
import { runtimeOf, type ClaudeRuntime } from './runtime';

const OUTSIDE =
  'Open this page in Claude, signed in, to read your connectors. Nothing here runs without them.';
const NO_MCP =
  'This view can’t read connectors. Open the page in Claude, signed in as someone it is shared with.';

/** The JSON the skill embedded in a script tag. */
export function readPageData(doc: Document): PageData {
  const el = doc.getElementById('strukt-page');
  if (!el?.textContent) throw new Error('This page has no dashboard in it. Publish it again from the skill.');
  return JSON.parse(el.textContent) as PageData;
}

/** The viewer's choices for the range and filter bar, kept in this browser only. */
const storeKey = (id: string) => `strukt-dashboard:${id}:vars`;
function loadChoices(id: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(storeKey(id));
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}
function saveChoices(id: string, v: Record<string, string>) {
  try {
    localStorage.setItem(storeKey(id), JSON.stringify(v));
  } catch {
    // Choices are a convenience: the defaults still work.
  }
}

/**
 * Follows the viewer's light or dark setting with the kit's own palettes: One Dark Pro Night Flat,
 * or the kit's light theme worked out the way the app works out any theme's tokens.
 */
export function followTheme(doc: Document, win: Window) {
  const root = doc.documentElement;
  const mq = win.matchMedia?.('(prefers-color-scheme: light)');
  const apply = () =>
    applyTokens(mq?.matches ? tokensFromVsCodeTheme(LIGHT_VSCODE_THEME) : DARK_TOKENS, root);
  apply();
  mq?.addEventListener?.('change', apply);
}

export interface StartOptions {
  doc?: Document;
  win?: Window;
  runtime?: ClaudeRuntime | null;
  runPattern?: (text: string, pattern: string) => Promise<ReadOutcome>;
}

/** Renders the page and starts its live sources. Resolves once the runtime answered (or didn't). */
export async function start({
  doc = document,
  win = window,
  runtime = runtimeOf(window),
  runPattern = (text, pattern) => runPatternInWorker(text, pattern),
}: StartOptions = {}) {
  followTheme(doc, win);
  const data = readPageData(doc);
  const { spec } = data;
  const listeners = new Set<(s: LiveSnapshot) => void>();
  const subscribe = (fn: (s: LiveSnapshot) => void) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  };
  let chosen = loadChoices(spec.id);
  let live: Live | null = null;
  let offline: string | null = runtime ? null : OUTSIDE;
  let install: (() => void) | null = null;
  let onPermissions: (() => void) | null = null;
  const root = createRoot(doc.getElementById('root')!);
  const render = () =>
    root.render(
      <App
        key={live ? 'live' : 'idle'}
        data={data}
        live={live}
        subscribe={subscribe}
        offline={offline}
        vars={effectiveVars(spec, chosen)}
        chosen={chosen}
        onChoose={(next) => {
          chosen = next;
          saveChoices(spec.id, chosen);
          live?.setVars(effectiveVars(spec, chosen));
          render();
        }}
        install={install}
        onPermissions={onPermissions}
      />,
    );
  render();
  if (!runtime) return;

  const needsModel = Object.values(spec.sources).some((s) => s.read.from === 'model');
  const needsKeep = Object.values(spec.sources).some((s) => s.keep);
  const [mcp, sample, db, user, desktop, permissions] = await Promise.all([
    runtime.use('mcp'),
    needsModel ? runtime.use('sample') : null,
    needsKeep ? runtime.use('db') : null,
    needsKeep ? runtime.use('user') : null,
    runtime.use('desktop'),
    runtime.use('permissions'),
  ]);
  if (permissions) onPermissions = () => void permissions.manage().catch(() => undefined);
  try {
    if (desktop && (await desktop.install.state()) === 'available')
      install = () => void desktop.install.request().catch(() => undefined);
  } catch {
    install = null;
  }
  if (!mcp) {
    offline = NO_MCP;
    render();
    return;
  }
  const userId = db && user ? await user.id().catch(() => null) : null;
  live = createLive({
    data,
    mcp,
    sample,
    keepStore: db && userId ? { db, userId } : null,
    vars: effectiveVars(spec, chosen),
    runPattern,
    onChange: (s) => listeners.forEach((fn) => fn(s)),
  });
  render();
  await live.start();
  return live;
}

if (typeof window !== 'undefined' && !(window as { __struktNoAutostart?: boolean }).__struktNoAutostart)
  void start().catch((error: Error) => {
    const el = document.getElementById('root');
    if (el) {
      const p = document.createElement('p');
      p.className = 'sk-fatal';
      p.textContent = error.message;
      el.replaceChildren(p);
    }
  });
