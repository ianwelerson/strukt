// Strukt Editor for Orca: the worker. Runs VSCodium's web server (MIT, Open VSX) for a
// workspace and opens it in an Orca browser tab, so a worktree gets the full workbench:
// extensions, language servers, debugger. Orca's own editor stays as it is.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createConnection, createServer } from 'node:net';
import { promisify } from 'node:util';
import type { OrcaWorkerApi } from 'orca/worker';
import type { EditorState } from './protocol';

const run = promisify(execFile);
const DATA = join(
  process.env.STRUKT_ORCA_DATA ?? join(homedir(), 'Library', 'Application Support', 'strukt-orca'),
  'editor',
);
/** The Strukt plugin's socket, when it runs: it says when idle editors should sleep (Strukt's governor). */
const ENGINE_SOCKET = join(
  process.env.STRUKT_ORCA_DATA ?? join(homedir(), 'Library', 'Application Support', 'strukt-orca'),
  'strukt',
  'engine.sock',
);

function engineEditors(): Promise<{ asleep: boolean; keptWarm: number; level: string } | null> {
  return new Promise((resolve) => {
    if (!existsSync(ENGINE_SOCKET)) return resolve(null);
    const c = createConnection(ENGINE_SOCKET);
    let buf = '';
    const t = setTimeout(() => {
      c.destroy();
      resolve(null);
    }, 3000);
    c.on('connect', () => c.write(`${JSON.stringify({ op: 'editors' })}\n`));
    c.on('data', (d) => (buf += d));
    c.on('error', () => {
      clearTimeout(t);
      resolve(null);
    });
    c.on('end', () => {
      clearTimeout(t);
      try {
        const m = JSON.parse(buf) as {
          ok: boolean;
          result?: { asleep: boolean; keptWarm: number; level: string };
        };
        resolve(m.ok && m.result ? m.result : null);
      } catch {
        resolve(null);
      }
    });
  });
}
const VERSION_DEFAULT = '1.143.17232';
/**
 * SHA-256 of each VSCodium web server build this plugin installs, by version and Mac. From the
 * release's asset digests when the pin was made. Bump with VERSION_DEFAULT.
 */
const REH_WEB_SHA256: Record<string, Partial<Record<NodeJS.Architecture, string>>> = {
  '1.143.17232': {
    arm64: '2a33e8d5c39cad9a1f6c81a56c908367a60738f08ff72304ff42b62652c41b01',
    x64: '414a4d2ec2abd60d9a2704d0dd205c256e13ece2f162a3889b914e4a92fb2184',
  },
};
const IDLE_CHECK_MS = 30_000;

/** Orca's default dark and light neutrals (its main.css), on VS Code's workbench. */
const ORCA_DARK = {
  'editor.background': '#1e1e1e',
  'editorGutter.background': '#1e1e1e',
  'minimap.background': '#1e1e1e',
  'sideBar.background': '#171717',
  'sideBarSectionHeader.background': '#171717',
  'sideBar.border': '#ffffff12',
  'activityBar.background': '#0a0a0a',
  'activityBar.border': '#ffffff12',
  'activityBar.foreground': '#f0f0f0',
  'activityBar.inactiveForeground': '#acacac',
  'activityBarBadge.background': '#e5e5e5',
  'activityBarBadge.foreground': '#171717',
  'titleBar.activeBackground': '#0a0a0a',
  'titleBar.inactiveBackground': '#0a0a0a',
  'titleBar.border': '#ffffff12',
  'editorGroupHeader.tabsBackground': '#171717',
  'editorGroupHeader.tabsBorder': '#ffffff12',
  'editorGroup.border': '#ffffff12',
  'tab.activeBackground': '#1e1e1e',
  'tab.inactiveBackground': '#171717',
  'tab.border': '#ffffff12',
  'tab.activeBorderTop': '#e5e5e5',
  'panel.background': '#171717',
  'panel.border': '#ffffff12',
  'statusBar.background': '#0a0a0a',
  'statusBar.border': '#ffffff12',
  'statusBar.foreground': '#acacac',
  'statusBar.noFolderBackground': '#0a0a0a',
  focusBorder: '#737373',
  'button.background': '#e5e5e5',
  'button.foreground': '#171717',
  'button.hoverBackground': '#f0f0f0',
  'input.background': '#0a0a0a',
  'input.border': '#ffffff26',
  'dropdown.background': '#171717',
  'list.activeSelectionBackground': '#404040',
  'list.inactiveSelectionBackground': '#262626',
  'list.hoverBackground': '#262626',
  'widget.border': '#ffffff12',
  'editorWidget.background': '#171717',
  'quickInput.background': '#171717',
  'menu.background': '#171717',
  'menu.border': '#ffffff12',
  'menu.selectionBackground': '#262626',
  'notifications.background': '#171717',
  'notifications.border': '#ffffff12',
  'editorHoverWidget.background': '#171717',
  'editorHoverWidget.border': '#ffffff12',
  'editorSuggestWidget.background': '#171717',
  'editorSuggestWidget.border': '#ffffff12',
  'peekView.border': '#404040',
  'terminal.background': '#171717',
  'panelTitle.activeBorder': '#e5e5e5',
  'panelSectionHeader.background': '#171717',
  'scrollbarSlider.background': '#ffffff1a',
  'scrollbarSlider.hoverBackground': '#ffffff2e',
  'scrollbarSlider.activeBackground': '#ffffff40',
  'badge.background': '#404040',
  'badge.foreground': '#fafafa',
  'progressBar.background': '#e5e5e5',
  'textLink.foreground': '#a3c4f3',
  'sideBarTitle.foreground': '#a1a1a1',
  'sideBarSectionHeader.border': '#ffffff12',
};
const ORCA_LIGHT = {
  'editor.background': '#ffffff',
  'editorGutter.background': '#ffffff',
  'minimap.background': '#ffffff',
  'sideBar.background': '#ffffff',
  'sideBarSectionHeader.background': '#ffffff',
  'sideBar.border': '#e5e5e5',
  'activityBar.background': '#ffffff',
  'activityBar.border': '#e5e5e5',
  'activityBar.foreground': '#0a0a0a',
  'activityBar.inactiveForeground': '#696969',
  'activityBarBadge.background': '#171717',
  'activityBarBadge.foreground': '#fafafa',
  'titleBar.activeBackground': '#ffffff',
  'titleBar.inactiveBackground': '#ffffff',
  'titleBar.border': '#e5e5e5',
  'editorGroupHeader.tabsBackground': '#f5f5f5',
  'editorGroupHeader.tabsBorder': '#e5e5e5',
  'editorGroup.border': '#e5e5e5',
  'tab.activeBackground': '#ffffff',
  'tab.inactiveBackground': '#f5f5f5',
  'tab.border': '#e5e5e5',
  'tab.activeBorderTop': '#171717',
  'panel.background': '#ffffff',
  'panel.border': '#e5e5e5',
  'statusBar.background': '#ffffff',
  'statusBar.border': '#e5e5e5',
  'statusBar.foreground': '#696969',
  'statusBar.noFolderBackground': '#ffffff',
  focusBorder: '#a1a1a1',
  'button.background': '#171717',
  'button.foreground': '#fafafa',
  'button.hoverBackground': '#262626',
  'input.background': '#ffffff',
  'input.border': '#e5e5e5',
  'dropdown.background': '#ffffff',
  'list.activeSelectionBackground': '#f5f5f5',
  'list.activeSelectionForeground': '#0a0a0a',
  'list.inactiveSelectionBackground': '#f5f5f5',
  'list.hoverBackground': '#f5f5f5',
  'widget.border': '#e5e5e5',
  'editorWidget.background': '#ffffff',
  'quickInput.background': '#ffffff',
  'menu.background': '#ffffff',
  'menu.border': '#e5e5e5',
  'menu.selectionBackground': '#f5f5f5',
  'menu.selectionForeground': '#0a0a0a',
  'notifications.background': '#ffffff',
  'notifications.border': '#e5e5e5',
  'editorHoverWidget.background': '#ffffff',
  'editorHoverWidget.border': '#e5e5e5',
  'editorSuggestWidget.background': '#ffffff',
  'editorSuggestWidget.border': '#e5e5e5',
  'peekView.border': '#d4d4d4',
  'terminal.background': '#ffffff',
  'panelTitle.activeBorder': '#171717',
  'panelSectionHeader.background': '#ffffff',
  'scrollbarSlider.background': '#0000001a',
  'scrollbarSlider.hoverBackground': '#0000002e',
  'scrollbarSlider.activeBackground': '#00000040',
  'badge.background': '#e5e5e5',
  'badge.foreground': '#171717',
  'progressBar.background': '#171717',
  'textLink.foreground': '#1d5fc7',
  'sideBarTitle.foreground': '#696969',
  'sideBarSectionHeader.border': '#e5e5e5',
};

/**
 * The workbench's settings before your own, as Strukt's editor sets them (its LAYOUT_DEFAULTS and
 * SCM_DEFAULTS, @strukt/editor/workbench) where they fit inside Orca: no welcome page, tips,
 * accounts, command center, layout or navigation controls, AI chat or minimap, no telemetry or
 * update checks, and the folder you opened in Orca is trusted. The activity bar sits at the top of
 * the side bar, compact like Orca's own panels. Your settings in VS Code still win.
 */
const WORKBENCH_DEFAULTS: Record<string, unknown> = {
  'workbench.startupEditor': 'none',
  'workbench.tips.enabled': false,
  'workbench.welcomePage.walkthroughs.openOnInstall': false,
  'workbench.editor.empty.hint': 'hidden',
  'security.workspace.trust.enabled': false,
  'workbench.activity.showAccounts': false,
  'workbench.activityBar.location': 'top',
  'window.commandCenter': false,
  'workbench.layoutControl.enabled': false,
  'workbench.navigationControl.enabled': false,
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'workbench.experimental.modernUI': false,
  'workbench.experimental.modernUIUppercaseViewHeaders': true,
  'chat.commandCenter.enabled': false,
  'chat.disableAIFeatures': true,
  'editor.minimap.enabled': false,
  'breadcrumbs.enabled': true,
  'terminal.integrated.tabs.hideCondition': 'singleTerminal',
  'telemetry.telemetryLevel': 'off',
  'extensions.autoCheckUpdates': false,
  'update.mode': 'none',
  'window.title': '${rootName}${separator}${activeEditorShort}',
  'git.openRepositoryInParentFolders': 'always',
  'git.showActionButton': { commit: true, publish: false, sync: false },
  'git.postCommitCommand': 'none',
  // Git is Orca's: no sync button in the status bar. The change markers in the gutter and the
  // explorer's colors stay, since they come from the same git extension.
  'git.enableStatusBarSync': false,
};

/** The Source Control tab, hidden while Orca manages git (the plugin's showSourceControl setting). */
const NO_SOURCE_CONTROL_CSS = `
html .monaco-workbench .composite-bar .action-item:has(.codicon-source-control-view-icon) { display: none !important; }
`;

/**
 * Strukt's editor CSS where it doesn't depend on Strukt's own chrome (apps/editor-frame style.css):
 * the open tab's accent at 2 px, menus and hovers rounded like Orca's, the command palette like a
 * dialog, and no white flash before the workbench paints.
 */
const WORKBENCH_CSS = `
html, body { background: var(--orca-bg, #171717); }
html .monaco-workbench .part.editor > .content .editor-group-container > .title .tabs-container > .tab.active.tab-border-top > .tab-border-top-container,
html .monaco-workbench .part.editor > .content .editor-group-container > .title .tabs-container > .tab.active.tab-border-top:not(:focus) > .tab-border-top-container,
html .monaco-workbench .part.editor > .content .editor-group-container > .title .tabs-container > .tab.selected.tab-border-top:not(:focus) > .tab-border-top-container { height: 2px; }
html .monaco-workbench .monaco-menu-container, html .monaco-workbench .monaco-menu-container .monaco-scrollable-element,
html .context-view .monaco-menu-container, html .context-view .monaco-menu-container .monaco-scrollable-element,
html .monaco-workbench .monaco-hover, html .monaco-workbench .editor-widget.suggest-widget { border-radius: 8px; }
html .monaco-workbench .quick-input-widget { border-radius: 12px; overflow: hidden; }
html .monaco-workbench .notifications-toasts .notification-toast { border-radius: 10px; }
/* No accounts: sign-in lives in Orca. */
html .monaco-workbench .action-item:has(> .codicon-accounts-view-bar-icon), html .monaco-workbench .action-item:has(.codicon-accounts-view-bar-icon) { display: none !important; }
html .monaco-workbench .part > .title > .title-label h2 { font-weight: 600; letter-spacing: 0.3px; }
`;
const SERVERS_FILE = join(DATA, 'servers.json');
const THEME_FILE = join(DATA, 'orca-theme.json');
const BRIDGE_VERSION = '0.0.5';

/**
 * "Strukt for Orca", a VS Code extension the server gets. VS Code's web build keeps user settings
 * in the browser, so the theme can't be written into a server-side file; this extension runs on
 * the server, reads THEME_FILE and sets the theme, Orca's colours and the editor font, live.
 */
const BRIDGE_PACKAGE = JSON.stringify({
  name: 'orca-bridge',
  publisher: 'strukt',
  version: BRIDGE_VERSION,
  displayName: 'Strukt for Orca',
  description: "Follows Orca's light and dark theme and editor font.",
  engines: { vscode: '^1.80.0' },
  main: './extension.js',
  activationEvents: ['*'],
  extensionKind: ['workspace'],
  // It only reads Orca's theme file, so it runs in folders you haven't trusted yet too.
  capabilities: { untrustedWorkspaces: { supported: true }, virtualWorkspaces: true },
});
const BRIDGE_CODE = `const vscode = require('vscode')
const fs = require('fs')
const FILE = process.env.STRUKT_ORCA_THEME_FILE
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
async function apply(first) {
  let t
  try { t = JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch { return }
  const c = vscode.workspace.getConfiguration()
  const set = (k, v) => (same(c.inspect(k)?.globalValue, v) ? undefined : c.update(k, v, vscode.ConfigurationTarget.Global))
  await set('workbench.colorTheme', t.scheme === 'light' ? 'Light Modern' : 'Dark Modern')
  await set('workbench.colorCustomizations', { '[Dark Modern]': t.dark, '[Dark 2026]': t.dark, '[Light Modern]': t.light, '[Light 2026]': t.light })
  for (const [k, v] of Object.entries(t.editor || {})) await set(k, v)
  void first
}
exports.activate = () => {
  if (!FILE) return
  void apply(true)
  fs.watchFile(FILE, { interval: 700 }, () => void apply(false))
}
exports.deactivate = () => FILE && fs.unwatchFile(FILE)
`;
const BRIDGE_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011"><Metadata><Identity Language="en-US" Id="orca-bridge" Version="${BRIDGE_VERSION}" Publisher="strukt"/><DisplayName>Strukt for Orca</DisplayName><Description xml:space="preserve">Follows Orca's light and dark theme.</Description><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.80.0"/></Properties></Metadata><Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>`;
const BRIDGE_TYPES =
  '<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * One VS Code server for every workspace, on a port and token kept between runs. One address means
 * the browser keeps VS Code's code cached and its settings, layout and open editors, so opening a
 * workspace after the first one is quick, and it doesn't start over each time.
 */
interface Server {
  /** Null for a server taken over after a worker restart: known by its pid only. */
  child: ChildProcess | null;
  pid: number;
  port: number;
  token: string;
  version: string;
  startedAt: number;
  idleSince: number | null;
  /** Open VS Code windows (browser connections). */
  connections: number;
  bytes: number;
}

/** A workspace shown in VS Code: its own Orca tab, so Show brings that tab back. */
interface OpenWorkspace {
  workspaceId: string;
  name: string;
  path: string;
  openedAt: number;
  pageId?: string;
  /** The server start its tab last loaded from: a restarted server needs the tab loaded again. */
  loadedFrom?: number;
}

/** The orca CLI that ships in the app this worker runs from. */
function orcaCli(): string | null {
  const i = process.execPath.indexOf('.app/Contents/');
  if (i < 0) return null;
  const cli = join(process.execPath.slice(0, i + '.app/Contents/'.length), 'Resources', 'bin', 'orca');
  return existsSync(cli) ? cli : null;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });

const sha256 = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const log = (m: string) => orca.log(m);
  mkdirSync(DATA, { recursive: true, mode: 0o700 });
  let server: Server | null = null;
  const opened = new Map<string, OpenWorkspace>();
  let install: EditorState['build'] = { status: 'missing', version: VERSION_DEFAULT, dir: '' };
  const changed = () => {
    orca.panels.post('editor.changed', { at: Date.now() });
    // Written down so a restarted worker takes the server back instead of orphaning it.
    const { child: _c, ...rest } = server ?? { child: null };
    // It holds the server's token: yours only.
    writeFileSync(
      SERVERS_FILE,
      JSON.stringify({ server: server ? rest : null, opened: [...opened.values()] }),
      { mode: 0o600 },
    );
    chmodSync(SERVERS_FILE, 0o600);
  };
  /** The port and token, kept so the address stays the same between runs. */
  const ADDRESS_FILE = join(DATA, 'address.json');
  const address = (): { port: number; token: string } | null => {
    try {
      return JSON.parse(readFileSync(ADDRESS_FILE, 'utf8')) as { port: number; token: string };
    } catch {
      return null;
    }
  };
  const portFree = (port: number) =>
    new Promise<boolean>((resolve) => {
      const t = createServer();
      t.once('error', () => resolve(false));
      t.listen(port, '127.0.0.1', () => t.close(() => resolve(true)));
    });

  const version = async () => {
    const v = await orca.settings.get('vscodiumVersion');
    return typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) ? v : VERSION_DEFAULT;
  };
  const buildDir = (v: string) => join(DATA, `vscodium-reh-web-darwin-${process.arch}-${v}`);

  async function refreshInstall() {
    const v = await version();
    const dir = buildDir(v);
    if (install.status === 'installing') return;
    install = existsSync(join(dir, 'bin', 'codium-server'))
      ? { status: 'ready', version: v, dir }
      : { status: 'missing', version: v, dir };
  }

  /** Downloads the pinned VSCodium web server from its GitHub release and checks its SHA-256. */
  async function installBuild() {
    const v = await version();
    const dir = buildDir(v);
    const name = `vscodium-reh-web-darwin-${process.arch}-${v}.tar.gz`;
    const base = `https://github.com/VSCodium/vscodium/releases/download/${v}/${name}`;
    install = { status: 'installing', version: v, dir };
    changed();
    const tmp = join(DATA, `${name}.part`);
    const partial = `${dir}.partial`;
    try {
      // The build runs as you: it must be the one this plugin was made with, checked against a
      // SHA-256 kept here, never only against a file from the same release.
      const pinned = REH_WEB_SHA256[v]?.[process.arch];
      if (!pinned)
        throw new Error(
          `This plugin has no checksum for VSCodium ${v}. Use ${VERSION_DEFAULT}, or a build you made (Local build).`,
        );
      const res = await fetch(base);
      if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
      writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
      const got = await sha256(tmp);
      if (got !== pinned) throw new Error('The download did not match its SHA-256. Nothing was installed.');
      // Unpacked aside, then moved in: a failed unpack never looks installed.
      rmSync(partial, { recursive: true, force: true });
      mkdirSync(partial, { recursive: true });
      await run('/usr/bin/tar', ['--no-same-owner', '-xzf', tmp, '-C', partial]);
      rmSync(dir, { recursive: true, force: true });
      renameSync(partial, dir);
      install = { status: 'ready', version: v, dir };
      log(`installed VSCodium web server ${v}`);
    } catch (e) {
      install = { status: 'failed', version: v, dir, message: (e as Error).message };
      log(`install failed: ${(e as Error).message}`);
    } finally {
      rmSync(tmp, { force: true });
      rmSync(partial, { recursive: true, force: true });
    }
    changed();
  }

  /** Packs and installs the bridge extension once per version. */
  async function ensureBridge() {
    const marker = join(DATA, 'extensions', `strukt.orca-bridge-${BRIDGE_VERSION}`);
    if (existsSync(marker) || install.status !== 'ready') return;
    const dir = join(DATA, 'bridge');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, 'extension'), { recursive: true });
    writeFileSync(join(dir, 'extension', 'package.json'), BRIDGE_PACKAGE);
    writeFileSync(join(dir, 'extension', 'extension.js'), BRIDGE_CODE);
    writeFileSync(join(dir, 'extension.vsixmanifest'), BRIDGE_MANIFEST);
    writeFileSync(join(dir, '[Content_Types].xml'), BRIDGE_TYPES);
    await run(
      '/usr/bin/zip',
      ['-qr', 'bridge.vsix', '[Content_Types].xml', 'extension.vsixmanifest', 'extension'],
      { cwd: dir },
    );
    await run(
      join(install.dir, 'bin', 'codium-server'),
      [
        '--install-extension',
        join(dir, 'bridge.vsix'),
        '--force',
        '--extensions-dir',
        join(DATA, 'extensions'),
      ],
      { timeout: 60_000 },
    );
    log(`installed the Strukt for Orca extension ${BRIDGE_VERSION}`);
  }

  /** macOS's appearance, which Orca follows when its theme is System (its default). */
  const macScheme = async (): Promise<'light' | 'dark'> =>
    (await run('/usr/bin/defaults', ['read', '-g', 'AppleInterfaceStyle'])
      .then((r) => r.stdout.trim())
      .catch(() => '')) === 'Dark'
      ? 'dark'
      : 'light';

  /**
   * Orca's scheme. A panel reports Orca's real one; when it differed from macOS at that moment,
   * Orca has its own theme set and we keep it, else Orca follows the system and so do we.
   */
  let reported: { scheme: 'light' | 'dark'; mac: 'light' | 'dark' } | null = null;
  async function currentScheme(): Promise<'light' | 'dark'> {
    const mac = await macScheme();
    if (reported && reported.scheme !== reported.mac) return reported.scheme;
    return mac;
  }

  let written = '';
  async function writeTheme() {
    const scheme = await currentScheme();
    const typography = await orca.host.call('editor.readTypography').catch(() => null);
    const body = JSON.stringify({
      scheme,
      dark: ORCA_DARK,
      light: ORCA_LIGHT,
      editor: typography
        ? {
            'editor.fontFamily': typography.cssFontFamily,
            'editor.fontSize': typography.fontSize,
            'editor.lineHeight': typography.lineHeight,
            'editor.fontLigatures': typography.fontLigatures,
            'editor.wordWrap': typography.wordWrap,
            'editor.minimap.enabled': typography.minimap,
          }
        : {},
    });
    if (body !== written) {
      written = body;
      writeFileSync(THEME_FILE, body);
    }
    showScm = (await orca.settings.get('showSourceControl')) === true;
    patchPage(scheme, typography);
  }

  /**
   * VS Code's page, with Strukt's defaults and Orca's colors before the workbench paints: a script
   * puts them in the page's configuration (`configurationDefaults` and `initialColorTheme`, the
   * options Strukt's editor uses) and a style adds Strukt's editor CSS. The server reads the page
   * for every window, so a theme change reaches the next one. The original stays beside it.
   */
  let patched = '';
  let showScm = false;
  function patchPage(
    scheme: 'light' | 'dark',
    typography: {
      cssFontFamily: string;
      fontSize: number;
      lineHeight: number;
      fontLigatures: boolean | string;
      wordWrap: string;
    } | null,
  ) {
    if (install.status !== 'ready') return;
    const dir = join(install.dir, 'out', 'vs', 'code', 'browser', 'workbench');
    const page = join(dir, 'workbench.html');
    const orig = join(dir, 'workbench.strukt-original.html');
    if (!existsSync(page)) return;
    if (!existsSync(orig)) writeFileSync(orig, readFileSync(page));
    const colors = scheme === 'light' ? ORCA_LIGHT : ORCA_DARK;
    const config = {
      defaults: {
        ...WORKBENCH_DEFAULTS,
        // VSCodium 1.143's own names for VS Code's modern themes (no 'Default' any more).
        'workbench.colorTheme': scheme === 'light' ? 'Light Modern' : 'Dark Modern',
        'workbench.colorCustomizations': {
          '[Dark Modern]': ORCA_DARK,
          '[Dark 2026]': ORCA_DARK,
          '[Light Modern]': ORCA_LIGHT,
          '[Light 2026]': ORCA_LIGHT,
        },
        ...(typography
          ? {
              'editor.fontFamily': typography.cssFontFamily,
              'editor.fontSize': typography.fontSize,
              'editor.lineHeight': typography.lineHeight,
              'editor.fontLigatures': typography.fontLigatures,
              'editor.wordWrap': typography.wordWrap,
            }
          : {}),
      },
      initial: { themeType: scheme, colors },
    };
    const json = JSON.stringify(config).replace(/</g, '\\u003c');
    const css = WORKBENCH_CSS + (showScm ? '' : NO_SOURCE_CONTROL_CSS);
    const inject = `<script nonce="{{WORKBENCH_SCRIPT_NONCE}}">(function(){var o=${json};var m=document.getElementById('vscode-workbench-web-configuration');try{var c=JSON.parse(m.getAttribute('data-settings'));c.configurationDefaults=Object.assign({},o.defaults,c.configurationDefaults||{});c.initialColorTheme=o.initial;m.setAttribute('data-settings',JSON.stringify(c))}catch(e){}document.documentElement.style.setProperty('--orca-bg',o.initial.colors['editor.background']||'');})()</script><style>${css}</style>`;
    const html = readFileSync(orig, 'utf8').replace(
      '<meta id="vscode-workbench-web-base-url"',
      `${inject}\n\t\t<meta id="vscode-workbench-web-base-url"`,
    );
    if (html === patched) return;
    patched = html;
    writeFileSync(page, html);
  }

  async function focused() {
    const ctx = await orca.host.call('workspace.readContext').catch(() => null);
    if (!ctx?.workspaceId) return null;
    const { workspaces } = await orca.host.call('workspace.list');
    const w =
      workspaces.find((x) => x.id === ctx.workspaceId) ??
      workspaces.find((x) => x.name === ctx.displayName && x.branch === ctx.branch);
    return w ? { workspaceId: w.id, name: w.name, path: w.path } : null;
  }

  let starting: Promise<Server> | null = null;
  /** The one VS Code server, started on first use and kept while a window is open. */
  async function start(): Promise<Server> {
    if (server && alive(server.pid) && server.version === install.version) return server;
    if (starting) return starting;
    starting = (async () => {
      await refreshInstall();
      if (install.status !== 'ready') throw new Error('Install the VSCodium web server first.');
      await ensureBridge().catch((e: Error) => log(`bridge: ${e.message}`));
      await writeTheme();
      // The same address as last time when it's free, so the browser keeps VS Code cached.
      const kept = address();
      // A server that's still shutting down holds the port for a moment: wait for it, up to 5 s,
      // since a new port means a new address, VS Code downloaded again and its settings gone.
      let keptFree = false;
      for (let i = 0; kept && i < 50 && !(keptFree = await portFree(kept.port)); i++)
        await new Promise((r) => setTimeout(r, 100));
      const port = kept && keptFree ? kept.port : await freePort();
      // A new port is a new address anyway: it gets a new token, so an old one never opens it.
      const token = kept && port === kept.port ? kept.token : randomBytes(16).toString('hex');
      writeFileSync(ADDRESS_FILE, JSON.stringify({ port, token }), { mode: 0o600 });
      const tokenFile = join(DATA, 'token');
      writeFileSync(tokenFile, token, { mode: 0o600 });
      const t0 = Date.now();
      const child = spawn(
        join(install.dir, 'bin', 'codium-server'),
        [
          '--host',
          '127.0.0.1',
          '--port',
          String(port),
          '--connection-token-file',
          tokenFile,
          '--server-data-dir',
          join(DATA, 'server-data'),
          '--user-data-dir',
          join(DATA, 'user-data'),
          '--extensions-dir',
          join(DATA, 'extensions'),
          '--telemetry-level',
          'off',
        ],
        // STRUKT_PROCESS=editor: the Strukt plugin counts it for memory and never pauses it.
        // Its own process group: codium-server is a script that starts node as its child, and
        // stopping only the script left node running (and holding the port).
        {
          env: { ...process.env, STRUKT_PROCESS: 'editor', STRUKT_ORCA_THEME_FILE: THEME_FILE },
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: true,
        },
      );
      const s: Server = {
        child,
        pid: child.pid ?? 0,
        port,
        token,
        version: install.version,
        startedAt: Date.now(),
        idleSince: null,
        connections: 0,
        bytes: 0,
      };
      server = s;
      child.stderr?.on('data', (d) => log(`[vscode] ${String(d).trim().slice(0, 300)}`));
      child.on('exit', (code, signal) => {
        log(
          `VS Code server stopped (${code !== null ? `exit code ${code}` : `signal ${signal ?? 'unknown'}`})`,
        );
        if (server === s) server = null;
        for (const o of opened.values()) delete o.pageId;
        changed();
      });
      // Ready when it answers HTTP: checked often, it's usually up in a fraction of a second.
      for (let i = 0; i < 150; i++) {
        const ok = await fetch(`http://127.0.0.1:${port}/?tkn=${token}`, { redirect: 'manual' })
          .then((r) => r.status < 500)
          .catch(() => false);
        if (ok) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      log(`VS Code server up on ${port} in ${Date.now() - t0} ms`);
      changed();
      return s;
    })();
    try {
      return await starting;
    } finally {
      starting = null;
    }
  }

  const urlOf = (s: Server, w: { path: string }) =>
    `http://127.0.0.1:${s.port}/?tkn=${s.token}&folder=${encodeURIComponent(w.path)}`;

  /** Brings the server's tab to the front, or opens one (focused) when it was closed. */
  async function openTab(srv: Server, s: OpenWorkspace): Promise<{ tab: boolean; message: string }> {
    const cli = orcaCli();
    if (!cli) return { tab: false, message: "Couldn't find Orca's command line tool to open a tab." };
    const where = ['--worktree', `path:${s.path}`];
    // A tab already showing this server (after a restart the remembered id is gone): reuse it.
    if (!s.pageId) {
      const list = await run(cli, ['tab', 'list', ...where, '--json'], { timeout: 15_000 }).catch(() => null);
      const tabs = list
        ? ((JSON.parse(list.stdout) as { result?: { tabs?: { browserPageId: string; url?: string }[] } })
            .result?.tabs ?? [])
        : [];
      const mine = tabs.find((t) => t.url?.startsWith(`http://127.0.0.1:${srv.port}/`));
      if (mine) s.pageId = mine.browserPageId;
    }
    if (s.pageId) {
      const switched = await run(cli, ['tab', 'switch', '--page', s.pageId, ...where, '--focus', '--json'], {
        timeout: 15_000,
      })
        .then(() => true)
        .catch(() => false);
      if (switched) {
        // The server restarted since this tab loaded: load it again, or VS Code shows that it
        // can't reconnect. Switching made it the active tab, which goto acts on.
        if (s.loadedFrom !== srv.startedAt) {
          await run(cli, ['goto', '--url', urlOf(srv, s), ...where, '--json'], { timeout: 15_000 }).catch(
            (e: Error) => log(`reload tab: ${e.message}`),
          );
          s.loadedFrom = srv.startedAt;
        }
        return { tab: true, message: `VS Code is open for ${s.name}.` };
      }
    }
    try {
      const out = await run(cli, ['tab', 'create', '--url', urlOf(srv, s), ...where, '--focus', '--json'], {
        timeout: 20_000,
      });
      const page = (JSON.parse(out.stdout) as { result?: { browserPageId?: string } }).result?.browserPageId;
      if (page) {
        s.pageId = page;
        s.loadedFrom = srv.startedAt;
        changed();
      }
      return { tab: true, message: `VS Code is open for ${s.name}.` };
    } catch (e) {
      return {
        tab: false,
        message: `VS Code runs, but Orca didn't open its tab: ${(e as Error).message.slice(0, 200)}`,
      };
    }
  }

  /** Signals the server's whole process group (the script and node under it), else the one pid. */
  const signalGroup = (pid: number, sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig);
    } catch {
      try {
        process.kill(pid, sig);
      } catch {
        // Already gone.
      }
    }
  };
  /**
   * Whether a saved pid is still this plugin's VS Code server: after a restart the number may
   * belong to anything else of yours, which must never be signalled.
   */
  async function isOurServer(pid: number, mark = `--server-data-dir ${join(DATA, 'server-data')}`) {
    const args = await run('/bin/ps', ['-ww', '-o', 'args=', '-p', String(pid)])
      .then((r) => r.stdout)
      .catch(() => '');
    return args.includes(mark);
  }
  function stop() {
    const s = server;
    if (!s) return;
    signalGroup(s.pid, 'SIGTERM');
    // It waits for open windows to close before it exits: after 2 s it's made to.
    setTimeout(() => signalGroup(s.pid, 'SIGKILL'), 2000);
    // Let go of it now: an open in the next 2 s starts a new server instead of getting this one.
    server = null;
    for (const o of opened.values()) delete o.pageId;
    changed();
  }

  /**
   * The server's memory (with every window's extension host) and its open windows. With none open
   * for the setting's minutes it stops; under memory pressure (the Strukt plugin says idle editors
   * sleep, as in Strukt) it stops as soon as no window is open. It starts again on the next open.
   */
  async function sweep() {
    const s = server;
    if (!s) return;
    if (!alive(s.pid)) {
      server = null;
      changed();
      return;
    }
    const idleMin = Number((await orca.settings.get('idleMinutes')) ?? 20);
    const gov = await engineEditors();
    // The server and everything under it (an extension host per window, the file watcher), by parent pid.
    const ps = await run('/bin/ps', ['-A', '-o', 'pid=,ppid=,rss=']).catch(() => ({ stdout: '' }));
    const kids = new Map<number, number[]>();
    const rss = new Map<number, number>();
    for (const [p, pp, r] of ps.stdout
      .trim()
      .split('\n')
      .map((l) => l.trim().split(/\s+/).map(Number))) {
      if (!p) continue;
      rss.set(p, (r ?? 0) * 1024);
      kids.set(pp!, [...(kids.get(pp!) ?? []), p]);
    }
    let total = 0;
    const stack = [s.pid];
    while (stack.length) {
      const cur = stack.pop()!;
      total += rss.get(cur) ?? 0;
      stack.push(...(kids.get(cur) ?? []));
    }
    s.bytes = total;
    const lsof = await run('/usr/sbin/lsof', ['-nP', `-iTCP@127.0.0.1:${s.port}`, '-sTCP:ESTABLISHED']).catch(
      () => ({ stdout: '' }),
    );
    // Each VS Code window keeps two connections (the workbench and its extension host).
    s.connections = Math.ceil(
      Math.max(0, lsof.stdout.split('\n').filter((l) => l.includes(`:${s.port}->`)).length) / 2,
    );
    if (s.connections > 0) s.idleSince = null;
    else s.idleSince ??= Date.now();
    if (idleMin > 0 && s.idleSince && Date.now() - s.idleSince > idleMin * 60_000) {
      log('stopping the idle VS Code server');
      stop();
    } else if (gov?.asleep && s.connections === 0) {
      // Strukt's idle editors sleep under memory pressure, with its grace: one you just opened
      // stays awake 5 minutes and it must have been idle 2, unless memory is critical (30 s).
      const severe = gov.level === 'critical' || gov.level === 'emergency';
      const idleFor = Date.now() - (s.idleSince ?? Date.now());
      const sinceOpen = Date.now() - lastOpenAt;
      if (severe ? idleFor > 30_000 : idleFor > 120_000 && sinceOpen > 5 * 60_000) {
        log(`memory is ${gov.level}: the idle VS Code server sleeps (it starts again when you open it)`);
        stop();
      }
    }
    changed();
  }

  const state = async (): Promise<EditorState> => {
    await refreshInstall();
    return {
      build: install,
      server: server
        ? {
            port: server.port,
            startedAt: server.startedAt,
            bytes: server.bytes,
            connections: server.connections,
            idleSince: server.idleSince,
          }
        : null,
      opened: [...opened.values()]
        .sort((a, b) => b.openedAt - a.openedAt)
        .map((o) => ({
          workspaceId: o.workspaceId,
          name: o.name,
          path: o.path,
          openedAt: o.openedAt,
          tab: Boolean(o.pageId),
        })),
      focused: await focused(),
      idleMinutes: Number((await orca.settings.get('idleMinutes')) ?? 20),
    };
  };

  let lastOpenAt = 0;
  async function open(workspaceId?: string, theme_?: 'light' | 'dark') {
    lastOpenAt = Date.now();
    if (theme_) reported = { scheme: theme_, mac: await macScheme() };
    let ws = await focused();
    if (workspaceId && ws?.workspaceId !== workspaceId) {
      const { workspaces } = await orca.host.call('workspace.list');
      const w = workspaces.find((x) => x.id === workspaceId);
      ws = w ? { workspaceId: w.id, name: w.name, path: w.path } : null;
    }
    if (!ws) throw new Error('Open a workspace in Orca first.');
    const srv = await start();
    const o = opened.get(ws.workspaceId) ?? { ...ws, openedAt: Date.now() };
    o.openedAt = Date.now();
    opened.set(ws.workspaceId, o);
    const r = await openTab(srv, o);
    changed();
    return { url: urlOf(srv, o), ...r };
  }

  orca.panels.handle('editor.state', async () => state());
  orca.panels.handle('editor.install', async () => {
    await installBuild();
    return { ok: true as const };
  });
  orca.panels.handle('editor.open', async ({ workspaceId, theme: t }) => open(workspaceId, t));
  /**
   * Closes a workspace's VS Code tab in Orca: the one it remembers, else any tab of that workspace
   * showing this plugin's VS Code (after a restart the remembered id is gone).
   */
  async function closeTab(o: OpenWorkspace) {
    const cli = orcaCli();
    if (!cli) return;
    const where = ['--worktree', `path:${o.path}`];
    const pages = new Set<string>(o.pageId ? [o.pageId] : []);
    const port = server?.port ?? address()?.port;
    const list = await run(cli, ['tab', 'list', ...where, '--json'], { timeout: 15_000 }).catch(() => null);
    const tabs = list
      ? ((JSON.parse(list.stdout) as { result?: { tabs?: { browserPageId: string; url?: string }[] } }).result
          ?.tabs ?? [])
      : [];
    for (const t of tabs)
      if (port && t.url?.startsWith(`http://127.0.0.1:${port}/`)) pages.add(t.browserPageId);
    log(
      `closing VS Code for ${o.name}: ${pages.size} tab${pages.size === 1 ? '' : 's'} (port ${port ?? 'unknown'}, ${tabs.length} in the workspace)`,
    );
    for (const page of pages)
      await run(cli, ['tab', 'close', '--page', page, ...where, '--json'], { timeout: 15_000 }).catch(
        (e: Error) => log(`close tab: ${e.message.slice(0, 160)}`),
      );
    delete o.pageId;
  }

  // Stop closes the VS Code tabs first: with the server gone they'd only show that it can't reconnect.
  orca.panels.handle('editor.stop', async () => {
    for (const o of opened.values()) await closeTab(o);
    opened.clear();
    stop();
    changed();
    return { ok: true as const };
  });
  // Closing a workspace's VS Code closes its tab too.
  orca.panels.handle('editor.forget', async ({ workspaceId }) => {
    const o = opened.get(workspaceId);
    if (o) await closeTab(o);
    opened.delete(workspaceId);
    changed();
    return { ok: true as const };
  });
  orca.panels.handle('editor.theme', async ({ theme: t }) => {
    reported = { scheme: t, mac: await macScheme() };
    await writeTheme();
    return { ok: true as const };
  });
  orca.commands.register('strukt.editor.open', async () => (await open()).message);
  orca.commands.register('strukt.editor.stopAll', async () => {
    for (const o of opened.values()) await closeTab(o);
    opened.clear();
    stop();
    changed();
    return 'Closed VS Code and stopped its server.';
  });

  /**
   * VS Code servers this plugin left running: earlier versions stopped only the script, so node
   * kept running (and holding the port). Anything using the plugin's own data folder that isn't
   * the server being taken back is stopped. Other VS Code servers on this Mac are never touched.
   */
  async function stopLeftovers(keepGroup: number | null) {
    const ps = await run('/bin/ps', ['-Ao', 'pid=,pgid=,args=']).catch(() => ({ stdout: '' }));
    const mark = `--server-data-dir ${join(DATA, 'server-data')}`;
    let n = 0;
    for (const line of ps.stdout.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      if (!m || !m[3]!.includes(mark)) continue;
      const pid = Number(m[1]);
      if (keepGroup !== null && (Number(m[2]) === keepGroup || pid === keepGroup)) continue;
      try {
        process.kill(pid, 'SIGKILL');
        n++;
      } catch {
        // Gone already.
      }
    }
    if (n)
      log(`stopped ${n} VS Code server process${n === 1 ? '' : 'es'} left running by an earlier version`);
  }

  // Take back the server an earlier run of this worker started, and the workspaces shown in it.
  try {
    const saved = JSON.parse(readFileSync(SERVERS_FILE, 'utf8')) as
      { server?: Omit<Server, 'child'> | null; opened?: OpenWorkspace[] } | unknown[];
    if (!Array.isArray(saved)) {
      if (saved.server?.pid && alive(saved.server.pid) && (await isOurServer(saved.server.pid)))
        server = { ...saved.server, child: null };
      for (const o of saved.opened ?? []) opened.set(o.workspaceId, o);
    } else {
      // The earlier version ran a server per workspace: those stop, the shared one replaces them.
      for (const old of saved as { pid?: number; name?: string }[])
        if (old.pid && alive(old.pid) && (await isOurServer(old.pid, 'codium-server'))) {
          log(`stopping an earlier per-workspace VS Code server (${old.name ?? old.pid})`);
          process.kill(old.pid, 'SIGTERM');
        }
    }
  } catch {
    // None yet.
  }
  // A server taken back was started before process groups: it's replaced on the next open.
  if (server) {
    const pg = await run('/bin/ps', ['-o', 'pgid=', '-p', String(server.pid)])
      .then((r) => Number(r.stdout.trim()))
      .catch(() => 0);
    if (pg !== server.pid) {
      log('the VS Code server from an earlier version is replaced');
      server = null;
    }
  }
  await stopLeftovers(server ? server.pid : null);
  await refreshInstall();
  // Reuse a build already on this Mac (the scratch download) when the setting names one.
  const local = await orca.settings.get('localBuild');
  if (
    install.status === 'missing' &&
    typeof local === 'string' &&
    existsSync(join(local, 'bin', 'codium-server'))
  ) {
    await run('/bin/cp', ['-cR', local, install.dir]).catch((e: Error) => log(`copy failed: ${e.message}`));
    await refreshInstall();
  }
  log(
    `Strukt Editor ready. Build ${install.status} (${install.version}). Orca CLI ${orcaCli() ?? 'not found'}. Data in ${DATA}`,
  );
  timers.add(setInterval(() => void sweep(), IDLE_CHECK_MS));
  // Follow Orca's scheme (through macOS when Orca follows the system) and its editor font.
  timers.add(setInterval(() => void writeTheme().catch(() => undefined), 3000));
  await writeTheme().catch(() => undefined);
}

const timers = new Set<ReturnType<typeof setInterval>>();
/**
 * Orca awaits this before it stops the worker. The VS Code server keeps running: the next worker
 * takes it back from servers.json, so open tabs don't lose their session.
 */
export async function deactivate(): Promise<void> {
  for (const t of timers) clearInterval(t);
  timers.clear();
}
