import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);
var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/worker.ts
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createConnection, createServer } from "node:net";
import { promisify } from "node:util";
var run = promisify(execFile);
var DATA = join(
  process.env.STRUKT_ORCA_DATA ?? join(homedir(), "Library", "Application Support", "strukt-orca"),
  "editor"
);
var ENGINE_SOCKET = join(
  process.env.STRUKT_ORCA_DATA ?? join(homedir(), "Library", "Application Support", "strukt-orca"),
  "strukt",
  "engine.sock"
);
function engineEditors() {
  return new Promise((resolve) => {
    if (!existsSync(ENGINE_SOCKET)) return resolve(null);
    const c = createConnection(ENGINE_SOCKET);
    let buf = "";
    const t = setTimeout(() => {
      c.destroy();
      resolve(null);
    }, 3e3);
    c.on("connect", () => c.write(`${JSON.stringify({ op: "editors" })}
`));
    c.on("data", (d) => buf += d);
    c.on("error", () => {
      clearTimeout(t);
      resolve(null);
    });
    c.on("end", () => {
      clearTimeout(t);
      try {
        const m = JSON.parse(buf);
        resolve(m.ok && m.result ? m.result : null);
      } catch {
        resolve(null);
      }
    });
  });
}
__name(engineEditors, "engineEditors");
var VERSION_DEFAULT = "1.143.17232";
var REH_WEB_SHA256 = {
  "1.143.17232": {
    arm64: "2a33e8d5c39cad9a1f6c81a56c908367a60738f08ff72304ff42b62652c41b01",
    x64: "414a4d2ec2abd60d9a2704d0dd205c256e13ece2f162a3889b914e4a92fb2184"
  }
};
var IDLE_CHECK_MS = 3e4;
var ORCA_DARK = {
  "editor.background": "#1e1e1e",
  "editorGutter.background": "#1e1e1e",
  "minimap.background": "#1e1e1e",
  "sideBar.background": "#171717",
  "sideBarSectionHeader.background": "#171717",
  "sideBar.border": "#ffffff12",
  "activityBar.background": "#0a0a0a",
  "activityBar.border": "#ffffff12",
  "activityBar.foreground": "#f0f0f0",
  "activityBar.inactiveForeground": "#acacac",
  "activityBarBadge.background": "#e5e5e5",
  "activityBarBadge.foreground": "#171717",
  "titleBar.activeBackground": "#0a0a0a",
  "titleBar.inactiveBackground": "#0a0a0a",
  "titleBar.border": "#ffffff12",
  "editorGroupHeader.tabsBackground": "#171717",
  "editorGroupHeader.tabsBorder": "#ffffff12",
  "editorGroup.border": "#ffffff12",
  "tab.activeBackground": "#1e1e1e",
  "tab.inactiveBackground": "#171717",
  "tab.border": "#ffffff12",
  "tab.activeBorderTop": "#e5e5e5",
  "panel.background": "#171717",
  "panel.border": "#ffffff12",
  "statusBar.background": "#0a0a0a",
  "statusBar.border": "#ffffff12",
  "statusBar.foreground": "#acacac",
  "statusBar.noFolderBackground": "#0a0a0a",
  focusBorder: "#737373",
  "button.background": "#e5e5e5",
  "button.foreground": "#171717",
  "button.hoverBackground": "#f0f0f0",
  "input.background": "#0a0a0a",
  "input.border": "#ffffff26",
  "dropdown.background": "#171717",
  "list.activeSelectionBackground": "#404040",
  "list.inactiveSelectionBackground": "#262626",
  "list.hoverBackground": "#262626",
  "widget.border": "#ffffff12",
  "editorWidget.background": "#171717",
  "quickInput.background": "#171717",
  "menu.background": "#171717",
  "menu.border": "#ffffff12",
  "menu.selectionBackground": "#262626",
  "notifications.background": "#171717",
  "notifications.border": "#ffffff12",
  "editorHoverWidget.background": "#171717",
  "editorHoverWidget.border": "#ffffff12",
  "editorSuggestWidget.background": "#171717",
  "editorSuggestWidget.border": "#ffffff12",
  "peekView.border": "#404040",
  "terminal.background": "#171717",
  "panelTitle.activeBorder": "#e5e5e5",
  "panelSectionHeader.background": "#171717",
  "scrollbarSlider.background": "#ffffff1a",
  "scrollbarSlider.hoverBackground": "#ffffff2e",
  "scrollbarSlider.activeBackground": "#ffffff40",
  "badge.background": "#404040",
  "badge.foreground": "#fafafa",
  "progressBar.background": "#e5e5e5",
  "textLink.foreground": "#a3c4f3",
  "sideBarTitle.foreground": "#a1a1a1",
  "sideBarSectionHeader.border": "#ffffff12"
};
var ORCA_LIGHT = {
  "editor.background": "#ffffff",
  "editorGutter.background": "#ffffff",
  "minimap.background": "#ffffff",
  "sideBar.background": "#ffffff",
  "sideBarSectionHeader.background": "#ffffff",
  "sideBar.border": "#e5e5e5",
  "activityBar.background": "#ffffff",
  "activityBar.border": "#e5e5e5",
  "activityBar.foreground": "#0a0a0a",
  "activityBar.inactiveForeground": "#696969",
  "activityBarBadge.background": "#171717",
  "activityBarBadge.foreground": "#fafafa",
  "titleBar.activeBackground": "#ffffff",
  "titleBar.inactiveBackground": "#ffffff",
  "titleBar.border": "#e5e5e5",
  "editorGroupHeader.tabsBackground": "#f5f5f5",
  "editorGroupHeader.tabsBorder": "#e5e5e5",
  "editorGroup.border": "#e5e5e5",
  "tab.activeBackground": "#ffffff",
  "tab.inactiveBackground": "#f5f5f5",
  "tab.border": "#e5e5e5",
  "tab.activeBorderTop": "#171717",
  "panel.background": "#ffffff",
  "panel.border": "#e5e5e5",
  "statusBar.background": "#ffffff",
  "statusBar.border": "#e5e5e5",
  "statusBar.foreground": "#696969",
  "statusBar.noFolderBackground": "#ffffff",
  focusBorder: "#a1a1a1",
  "button.background": "#171717",
  "button.foreground": "#fafafa",
  "button.hoverBackground": "#262626",
  "input.background": "#ffffff",
  "input.border": "#e5e5e5",
  "dropdown.background": "#ffffff",
  "list.activeSelectionBackground": "#f5f5f5",
  "list.activeSelectionForeground": "#0a0a0a",
  "list.inactiveSelectionBackground": "#f5f5f5",
  "list.hoverBackground": "#f5f5f5",
  "widget.border": "#e5e5e5",
  "editorWidget.background": "#ffffff",
  "quickInput.background": "#ffffff",
  "menu.background": "#ffffff",
  "menu.border": "#e5e5e5",
  "menu.selectionBackground": "#f5f5f5",
  "menu.selectionForeground": "#0a0a0a",
  "notifications.background": "#ffffff",
  "notifications.border": "#e5e5e5",
  "editorHoverWidget.background": "#ffffff",
  "editorHoverWidget.border": "#e5e5e5",
  "editorSuggestWidget.background": "#ffffff",
  "editorSuggestWidget.border": "#e5e5e5",
  "peekView.border": "#d4d4d4",
  "terminal.background": "#ffffff",
  "panelTitle.activeBorder": "#171717",
  "panelSectionHeader.background": "#ffffff",
  "scrollbarSlider.background": "#0000001a",
  "scrollbarSlider.hoverBackground": "#0000002e",
  "scrollbarSlider.activeBackground": "#00000040",
  "badge.background": "#e5e5e5",
  "badge.foreground": "#171717",
  "progressBar.background": "#171717",
  "textLink.foreground": "#1d5fc7",
  "sideBarTitle.foreground": "#696969",
  "sideBarSectionHeader.border": "#e5e5e5"
};
var WORKBENCH_DEFAULTS = {
  "workbench.startupEditor": "none",
  "workbench.tips.enabled": false,
  "workbench.welcomePage.walkthroughs.openOnInstall": false,
  "workbench.editor.empty.hint": "hidden",
  "security.workspace.trust.enabled": false,
  "workbench.activity.showAccounts": false,
  "workbench.activityBar.location": "top",
  "window.commandCenter": false,
  "workbench.layoutControl.enabled": false,
  "workbench.navigationControl.enabled": false,
  "workbench.secondarySideBar.defaultVisibility": "hidden",
  "workbench.experimental.modernUI": false,
  "workbench.experimental.modernUIUppercaseViewHeaders": true,
  "chat.commandCenter.enabled": false,
  "chat.disableAIFeatures": true,
  "editor.minimap.enabled": false,
  "breadcrumbs.enabled": true,
  "terminal.integrated.tabs.hideCondition": "singleTerminal",
  "telemetry.telemetryLevel": "off",
  "extensions.autoCheckUpdates": false,
  "update.mode": "none",
  "window.title": "${rootName}${separator}${activeEditorShort}",
  "git.openRepositoryInParentFolders": "always",
  "git.showActionButton": { commit: true, publish: false, sync: false },
  "git.postCommitCommand": "none",
  // Git is Orca's: no sync button in the status bar. The change markers in the gutter and the
  // explorer's colors stay, since they come from the same git extension.
  "git.enableStatusBarSync": false
};
var NO_SOURCE_CONTROL_CSS = `
html .monaco-workbench .composite-bar .action-item:has(.codicon-source-control-view-icon) { display: none !important; }
`;
var WORKBENCH_CSS = `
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
var SERVERS_FILE = join(DATA, "servers.json");
var THEME_FILE = join(DATA, "orca-theme.json");
var BRIDGE_VERSION = "0.0.5";
var BRIDGE_PACKAGE = JSON.stringify({
  name: "orca-bridge",
  publisher: "strukt",
  version: BRIDGE_VERSION,
  displayName: "Strukt for Orca",
  description: "Follows Orca's light and dark theme and editor font.",
  engines: { vscode: "^1.80.0" },
  main: "./extension.js",
  activationEvents: ["*"],
  extensionKind: ["workspace"],
  // It only reads Orca's theme file, so it runs in folders you haven't trusted yet too.
  capabilities: { untrustedWorkspaces: { supported: true }, virtualWorkspaces: true }
});
var BRIDGE_CODE = `const vscode = require('vscode')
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
var BRIDGE_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011"><Metadata><Identity Language="en-US" Id="orca-bridge" Version="${BRIDGE_VERSION}" Publisher="strukt"/><DisplayName>Strukt for Orca</DisplayName><Description xml:space="preserve">Follows Orca's light and dark theme.</Description><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.80.0"/></Properties></Metadata><Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>`;
var BRIDGE_TYPES = '<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension=".json" ContentType="application/json"/><Default Extension=".js" ContentType="application/javascript"/><Default Extension=".vsixmanifest" ContentType="text/xml"/></Types>';
var alive = /* @__PURE__ */ __name((pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}, "alive");
function orcaCli() {
  const i = process.execPath.indexOf(".app/Contents/");
  if (i < 0) return null;
  const cli = join(process.execPath.slice(0, i + ".app/Contents/".length), "Resources", "bin", "orca");
  return existsSync(cli) ? cli : null;
}
__name(orcaCli, "orcaCli");
var freePort = /* @__PURE__ */ __name(() => new Promise((resolve, reject) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => {
    const port = s.address().port;
    s.close(() => resolve(port));
  });
  s.on("error", reject);
}), "freePort");
var sha256 = /* @__PURE__ */ __name((file) => new Promise((resolve, reject) => {
  const h = createHash("sha256");
  createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
}), "sha256");
async function activate(orca) {
  const log = /* @__PURE__ */ __name((m) => orca.log(m), "log");
  mkdirSync(DATA, { recursive: true, mode: 448 });
  let server = null;
  const opened = /* @__PURE__ */ new Map();
  let install = { status: "missing", version: VERSION_DEFAULT, dir: "" };
  const changed = /* @__PURE__ */ __name(() => {
    orca.panels.post("editor.changed", { at: Date.now() });
    const { child: _c, ...rest } = server ?? { child: null };
    writeFileSync(
      SERVERS_FILE,
      JSON.stringify({ server: server ? rest : null, opened: [...opened.values()] }),
      { mode: 384 }
    );
    chmodSync(SERVERS_FILE, 384);
  }, "changed");
  const ADDRESS_FILE = join(DATA, "address.json");
  const address = /* @__PURE__ */ __name(() => {
    try {
      return JSON.parse(readFileSync(ADDRESS_FILE, "utf8"));
    } catch {
      return null;
    }
  }, "address");
  const portFree = /* @__PURE__ */ __name((port) => new Promise((resolve) => {
    const t = createServer();
    t.once("error", () => resolve(false));
    t.listen(port, "127.0.0.1", () => t.close(() => resolve(true)));
  }), "portFree");
  const version = /* @__PURE__ */ __name(async () => {
    const v = await orca.settings.get("vscodiumVersion");
    return typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v) ? v : VERSION_DEFAULT;
  }, "version");
  const buildDir = /* @__PURE__ */ __name((v) => join(DATA, `vscodium-reh-web-darwin-${process.arch}-${v}`), "buildDir");
  async function refreshInstall() {
    const v = await version();
    const dir = buildDir(v);
    if (install.status === "installing") return;
    install = existsSync(join(dir, "bin", "codium-server")) ? { status: "ready", version: v, dir } : { status: "missing", version: v, dir };
  }
  __name(refreshInstall, "refreshInstall");
  async function installBuild() {
    const v = await version();
    const dir = buildDir(v);
    const name = `vscodium-reh-web-darwin-${process.arch}-${v}.tar.gz`;
    const base = `https://github.com/VSCodium/vscodium/releases/download/${v}/${name}`;
    install = { status: "installing", version: v, dir };
    changed();
    const tmp = join(DATA, `${name}.part`);
    const partial = `${dir}.partial`;
    try {
      const pinned = REH_WEB_SHA256[v]?.[process.arch];
      if (!pinned)
        throw new Error(
          `This plugin has no checksum for VSCodium ${v}. Use ${VERSION_DEFAULT}, or a build you made (Local build).`
        );
      const res = await fetch(base);
      if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
      writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
      const got = await sha256(tmp);
      if (got !== pinned) throw new Error("The download did not match its SHA-256. Nothing was installed.");
      rmSync(partial, { recursive: true, force: true });
      mkdirSync(partial, { recursive: true });
      await run("/usr/bin/tar", ["--no-same-owner", "-xzf", tmp, "-C", partial]);
      rmSync(dir, { recursive: true, force: true });
      renameSync(partial, dir);
      install = { status: "ready", version: v, dir };
      log(`installed VSCodium web server ${v}`);
    } catch (e) {
      install = { status: "failed", version: v, dir, message: e.message };
      log(`install failed: ${e.message}`);
    } finally {
      rmSync(tmp, { force: true });
      rmSync(partial, { recursive: true, force: true });
    }
    changed();
  }
  __name(installBuild, "installBuild");
  async function ensureBridge() {
    const marker = join(DATA, "extensions", `strukt.orca-bridge-${BRIDGE_VERSION}`);
    if (existsSync(marker) || install.status !== "ready") return;
    const dir = join(DATA, "bridge");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, "extension"), { recursive: true });
    writeFileSync(join(dir, "extension", "package.json"), BRIDGE_PACKAGE);
    writeFileSync(join(dir, "extension", "extension.js"), BRIDGE_CODE);
    writeFileSync(join(dir, "extension.vsixmanifest"), BRIDGE_MANIFEST);
    writeFileSync(join(dir, "[Content_Types].xml"), BRIDGE_TYPES);
    await run(
      "/usr/bin/zip",
      ["-qr", "bridge.vsix", "[Content_Types].xml", "extension.vsixmanifest", "extension"],
      { cwd: dir }
    );
    await run(
      join(install.dir, "bin", "codium-server"),
      [
        "--install-extension",
        join(dir, "bridge.vsix"),
        "--force",
        "--extensions-dir",
        join(DATA, "extensions")
      ],
      { timeout: 6e4 }
    );
    log(`installed the Strukt for Orca extension ${BRIDGE_VERSION}`);
  }
  __name(ensureBridge, "ensureBridge");
  const macScheme = /* @__PURE__ */ __name(async () => await run("/usr/bin/defaults", ["read", "-g", "AppleInterfaceStyle"]).then((r) => r.stdout.trim()).catch(() => "") === "Dark" ? "dark" : "light", "macScheme");
  let reported = null;
  async function currentScheme() {
    const mac = await macScheme();
    if (reported && reported.scheme !== reported.mac) return reported.scheme;
    return mac;
  }
  __name(currentScheme, "currentScheme");
  let written = "";
  async function writeTheme() {
    const scheme = await currentScheme();
    const typography = await orca.host.call("editor.readTypography").catch(() => null);
    const body = JSON.stringify({
      scheme,
      dark: ORCA_DARK,
      light: ORCA_LIGHT,
      editor: typography ? {
        "editor.fontFamily": typography.cssFontFamily,
        "editor.fontSize": typography.fontSize,
        "editor.lineHeight": typography.lineHeight,
        "editor.fontLigatures": typography.fontLigatures,
        "editor.wordWrap": typography.wordWrap,
        "editor.minimap.enabled": typography.minimap
      } : {}
    });
    if (body !== written) {
      written = body;
      writeFileSync(THEME_FILE, body);
    }
    showScm = await orca.settings.get("showSourceControl") === true;
    patchPage(scheme, typography);
  }
  __name(writeTheme, "writeTheme");
  let patched = "";
  let showScm = false;
  function patchPage(scheme, typography) {
    if (install.status !== "ready") return;
    const dir = join(install.dir, "out", "vs", "code", "browser", "workbench");
    const page = join(dir, "workbench.html");
    const orig = join(dir, "workbench.strukt-original.html");
    if (!existsSync(page)) return;
    if (!existsSync(orig)) writeFileSync(orig, readFileSync(page));
    const colors = scheme === "light" ? ORCA_LIGHT : ORCA_DARK;
    const config = {
      defaults: {
        ...WORKBENCH_DEFAULTS,
        // VSCodium 1.143's own names for VS Code's modern themes (no 'Default' any more).
        "workbench.colorTheme": scheme === "light" ? "Light Modern" : "Dark Modern",
        "workbench.colorCustomizations": {
          "[Dark Modern]": ORCA_DARK,
          "[Dark 2026]": ORCA_DARK,
          "[Light Modern]": ORCA_LIGHT,
          "[Light 2026]": ORCA_LIGHT
        },
        ...typography ? {
          "editor.fontFamily": typography.cssFontFamily,
          "editor.fontSize": typography.fontSize,
          "editor.lineHeight": typography.lineHeight,
          "editor.fontLigatures": typography.fontLigatures,
          "editor.wordWrap": typography.wordWrap
        } : {}
      },
      initial: { themeType: scheme, colors }
    };
    const json = JSON.stringify(config).replace(/</g, "\\u003c");
    const css = WORKBENCH_CSS + (showScm ? "" : NO_SOURCE_CONTROL_CSS);
    const inject = `<script nonce="{{WORKBENCH_SCRIPT_NONCE}}">(function(){var o=${json};var m=document.getElementById('vscode-workbench-web-configuration');try{var c=JSON.parse(m.getAttribute('data-settings'));c.configurationDefaults=Object.assign({},o.defaults,c.configurationDefaults||{});c.initialColorTheme=o.initial;m.setAttribute('data-settings',JSON.stringify(c))}catch(e){}document.documentElement.style.setProperty('--orca-bg',o.initial.colors['editor.background']||'');})()</script><style>${css}</style>`;
    const html = readFileSync(orig, "utf8").replace(
      '<meta id="vscode-workbench-web-base-url"',
      `${inject}
		<meta id="vscode-workbench-web-base-url"`
    );
    if (html === patched) return;
    patched = html;
    writeFileSync(page, html);
  }
  __name(patchPage, "patchPage");
  async function focused() {
    const ctx = await orca.host.call("workspace.readContext").catch(() => null);
    if (!ctx?.workspaceId) return null;
    const { workspaces } = await orca.host.call("workspace.list");
    const w = workspaces.find((x) => x.id === ctx.workspaceId) ?? workspaces.find((x) => x.name === ctx.displayName && x.branch === ctx.branch);
    return w ? { workspaceId: w.id, name: w.name, path: w.path } : null;
  }
  __name(focused, "focused");
  let starting = null;
  async function start() {
    if (server && alive(server.pid) && server.version === install.version) return server;
    if (starting) return starting;
    starting = (async () => {
      await refreshInstall();
      if (install.status !== "ready") throw new Error("Install the VSCodium web server first.");
      await ensureBridge().catch((e) => log(`bridge: ${e.message}`));
      await writeTheme();
      const kept = address();
      let keptFree = false;
      for (let i = 0; kept && i < 50 && !(keptFree = await portFree(kept.port)); i++)
        await new Promise((r) => setTimeout(r, 100));
      const port = kept && keptFree ? kept.port : await freePort();
      const token = kept && port === kept.port ? kept.token : randomBytes(16).toString("hex");
      writeFileSync(ADDRESS_FILE, JSON.stringify({ port, token }), { mode: 384 });
      const tokenFile = join(DATA, "token");
      writeFileSync(tokenFile, token, { mode: 384 });
      const t0 = Date.now();
      const child = spawn(
        join(install.dir, "bin", "codium-server"),
        [
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--connection-token-file",
          tokenFile,
          "--server-data-dir",
          join(DATA, "server-data"),
          "--user-data-dir",
          join(DATA, "user-data"),
          "--extensions-dir",
          join(DATA, "extensions"),
          "--telemetry-level",
          "off"
        ],
        // STRUKT_PROCESS=editor: the Strukt plugin counts it for memory and never pauses it.
        // Its own process group: codium-server is a script that starts node as its child, and
        // stopping only the script left node running (and holding the port).
        {
          env: { ...process.env, STRUKT_PROCESS: "editor", STRUKT_ORCA_THEME_FILE: THEME_FILE },
          stdio: ["ignore", "pipe", "pipe"],
          detached: true
        }
      );
      const s = {
        child,
        pid: child.pid ?? 0,
        port,
        token,
        version: install.version,
        startedAt: Date.now(),
        idleSince: null,
        connections: 0,
        bytes: 0
      };
      server = s;
      child.stderr?.on("data", (d) => log(`[vscode] ${String(d).trim().slice(0, 300)}`));
      child.on("exit", (code, signal) => {
        log(
          `VS Code server stopped (${code !== null ? `exit code ${code}` : `signal ${signal ?? "unknown"}`})`
        );
        if (server === s) server = null;
        for (const o of opened.values()) delete o.pageId;
        changed();
      });
      for (let i = 0; i < 150; i++) {
        const ok = await fetch(`http://127.0.0.1:${port}/?tkn=${token}`, { redirect: "manual" }).then((r) => r.status < 500).catch(() => false);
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
  __name(start, "start");
  const urlOf = /* @__PURE__ */ __name((s, w) => `http://127.0.0.1:${s.port}/?tkn=${s.token}&folder=${encodeURIComponent(w.path)}`, "urlOf");
  async function openTab(srv, s) {
    const cli = orcaCli();
    if (!cli) return { tab: false, message: "Couldn't find Orca's command line tool to open a tab." };
    const where = ["--worktree", `path:${s.path}`];
    if (!s.pageId) {
      const list = await run(cli, ["tab", "list", ...where, "--json"], { timeout: 15e3 }).catch(() => null);
      const tabs = list ? JSON.parse(list.stdout).result?.tabs ?? [] : [];
      const mine = tabs.find((t) => t.url?.startsWith(`http://127.0.0.1:${srv.port}/`));
      if (mine) s.pageId = mine.browserPageId;
    }
    if (s.pageId) {
      const switched = await run(cli, ["tab", "switch", "--page", s.pageId, ...where, "--focus", "--json"], {
        timeout: 15e3
      }).then(() => true).catch(() => false);
      if (switched) {
        if (s.loadedFrom !== srv.startedAt) {
          await run(cli, ["goto", "--url", urlOf(srv, s), ...where, "--json"], { timeout: 15e3 }).catch(
            (e) => log(`reload tab: ${e.message}`)
          );
          s.loadedFrom = srv.startedAt;
        }
        return { tab: true, message: `VS Code is open for ${s.name}.` };
      }
    }
    try {
      const out = await run(cli, ["tab", "create", "--url", urlOf(srv, s), ...where, "--focus", "--json"], {
        timeout: 2e4
      });
      const page = JSON.parse(out.stdout).result?.browserPageId;
      if (page) {
        s.pageId = page;
        s.loadedFrom = srv.startedAt;
        changed();
      }
      return { tab: true, message: `VS Code is open for ${s.name}.` };
    } catch (e) {
      return {
        tab: false,
        message: `VS Code runs, but Orca didn't open its tab: ${e.message.slice(0, 200)}`
      };
    }
  }
  __name(openTab, "openTab");
  const signalGroup = /* @__PURE__ */ __name((pid, sig) => {
    try {
      process.kill(-pid, sig);
    } catch {
      try {
        process.kill(pid, sig);
      } catch {
      }
    }
  }, "signalGroup");
  async function isOurServer(pid, mark = `--server-data-dir ${join(DATA, "server-data")}`) {
    const args = await run("/bin/ps", ["-ww", "-o", "args=", "-p", String(pid)]).then((r) => r.stdout).catch(() => "");
    return args.includes(mark);
  }
  __name(isOurServer, "isOurServer");
  function stop() {
    const s = server;
    if (!s) return;
    signalGroup(s.pid, "SIGTERM");
    setTimeout(() => signalGroup(s.pid, "SIGKILL"), 2e3);
    server = null;
    for (const o of opened.values()) delete o.pageId;
    changed();
  }
  __name(stop, "stop");
  async function sweep() {
    const s = server;
    if (!s) return;
    if (!alive(s.pid)) {
      server = null;
      changed();
      return;
    }
    const idleMin = Number(await orca.settings.get("idleMinutes") ?? 20);
    const gov = await engineEditors();
    const ps = await run("/bin/ps", ["-A", "-o", "pid=,ppid=,rss="]).catch(() => ({ stdout: "" }));
    const kids = /* @__PURE__ */ new Map();
    const rss = /* @__PURE__ */ new Map();
    for (const [p, pp, r] of ps.stdout.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number))) {
      if (!p) continue;
      rss.set(p, (r ?? 0) * 1024);
      kids.set(pp, [...kids.get(pp) ?? [], p]);
    }
    let total = 0;
    const stack = [s.pid];
    while (stack.length) {
      const cur = stack.pop();
      total += rss.get(cur) ?? 0;
      stack.push(...kids.get(cur) ?? []);
    }
    s.bytes = total;
    const lsof = await run("/usr/sbin/lsof", ["-nP", `-iTCP@127.0.0.1:${s.port}`, "-sTCP:ESTABLISHED"]).catch(
      () => ({ stdout: "" })
    );
    s.connections = Math.ceil(
      Math.max(0, lsof.stdout.split("\n").filter((l) => l.includes(`:${s.port}->`)).length) / 2
    );
    if (s.connections > 0) s.idleSince = null;
    else s.idleSince ??= Date.now();
    if (idleMin > 0 && s.idleSince && Date.now() - s.idleSince > idleMin * 6e4) {
      log("stopping the idle VS Code server");
      stop();
    } else if (gov?.asleep && s.connections === 0) {
      const severe = gov.level === "critical" || gov.level === "emergency";
      const idleFor = Date.now() - (s.idleSince ?? Date.now());
      const sinceOpen = Date.now() - lastOpenAt;
      if (severe ? idleFor > 3e4 : idleFor > 12e4 && sinceOpen > 5 * 6e4) {
        log(`memory is ${gov.level}: the idle VS Code server sleeps (it starts again when you open it)`);
        stop();
      }
    }
    changed();
  }
  __name(sweep, "sweep");
  const state = /* @__PURE__ */ __name(async () => {
    await refreshInstall();
    return {
      build: install,
      server: server ? {
        port: server.port,
        startedAt: server.startedAt,
        bytes: server.bytes,
        connections: server.connections,
        idleSince: server.idleSince
      } : null,
      opened: [...opened.values()].sort((a, b) => b.openedAt - a.openedAt).map((o) => ({
        workspaceId: o.workspaceId,
        name: o.name,
        path: o.path,
        openedAt: o.openedAt,
        tab: Boolean(o.pageId)
      })),
      focused: await focused(),
      idleMinutes: Number(await orca.settings.get("idleMinutes") ?? 20)
    };
  }, "state");
  let lastOpenAt = 0;
  async function open(workspaceId, theme_) {
    lastOpenAt = Date.now();
    if (theme_) reported = { scheme: theme_, mac: await macScheme() };
    let ws = await focused();
    if (workspaceId && ws?.workspaceId !== workspaceId) {
      const { workspaces } = await orca.host.call("workspace.list");
      const w = workspaces.find((x) => x.id === workspaceId);
      ws = w ? { workspaceId: w.id, name: w.name, path: w.path } : null;
    }
    if (!ws) throw new Error("Open a workspace in Orca first.");
    const srv = await start();
    const o = opened.get(ws.workspaceId) ?? { ...ws, openedAt: Date.now() };
    o.openedAt = Date.now();
    opened.set(ws.workspaceId, o);
    const r = await openTab(srv, o);
    changed();
    return { url: urlOf(srv, o), ...r };
  }
  __name(open, "open");
  orca.panels.handle("editor.state", async () => state());
  orca.panels.handle("editor.install", async () => {
    await installBuild();
    return { ok: true };
  });
  orca.panels.handle("editor.open", async ({ workspaceId, theme: t }) => open(workspaceId, t));
  async function closeTab(o) {
    const cli = orcaCli();
    if (!cli) return;
    const where = ["--worktree", `path:${o.path}`];
    const pages = new Set(o.pageId ? [o.pageId] : []);
    const port = server?.port ?? address()?.port;
    const list = await run(cli, ["tab", "list", ...where, "--json"], { timeout: 15e3 }).catch(() => null);
    const tabs = list ? JSON.parse(list.stdout).result?.tabs ?? [] : [];
    for (const t of tabs)
      if (port && t.url?.startsWith(`http://127.0.0.1:${port}/`)) pages.add(t.browserPageId);
    log(
      `closing VS Code for ${o.name}: ${pages.size} tab${pages.size === 1 ? "" : "s"} (port ${port ?? "unknown"}, ${tabs.length} in the workspace)`
    );
    for (const page of pages)
      await run(cli, ["tab", "close", "--page", page, ...where, "--json"], { timeout: 15e3 }).catch(
        (e) => log(`close tab: ${e.message.slice(0, 160)}`)
      );
    delete o.pageId;
  }
  __name(closeTab, "closeTab");
  orca.panels.handle("editor.stop", async () => {
    for (const o of opened.values()) await closeTab(o);
    opened.clear();
    stop();
    changed();
    return { ok: true };
  });
  orca.panels.handle("editor.forget", async ({ workspaceId }) => {
    const o = opened.get(workspaceId);
    if (o) await closeTab(o);
    opened.delete(workspaceId);
    changed();
    return { ok: true };
  });
  orca.panels.handle("editor.theme", async ({ theme: t }) => {
    reported = { scheme: t, mac: await macScheme() };
    await writeTheme();
    return { ok: true };
  });
  orca.commands.register("strukt.editor.open", async () => (await open()).message);
  orca.commands.register("strukt.editor.stopAll", async () => {
    for (const o of opened.values()) await closeTab(o);
    opened.clear();
    stop();
    changed();
    return "Closed VS Code and stopped its server.";
  });
  async function stopLeftovers(keepGroup) {
    const ps = await run("/bin/ps", ["-Ao", "pid=,pgid=,args="]).catch(() => ({ stdout: "" }));
    const mark = `--server-data-dir ${join(DATA, "server-data")}`;
    let n = 0;
    for (const line of ps.stdout.split("\n")) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      if (!m || !m[3].includes(mark)) continue;
      const pid = Number(m[1]);
      if (keepGroup !== null && (Number(m[2]) === keepGroup || pid === keepGroup)) continue;
      try {
        process.kill(pid, "SIGKILL");
        n++;
      } catch {
      }
    }
    if (n)
      log(`stopped ${n} VS Code server process${n === 1 ? "" : "es"} left running by an earlier version`);
  }
  __name(stopLeftovers, "stopLeftovers");
  try {
    const saved = JSON.parse(readFileSync(SERVERS_FILE, "utf8"));
    if (!Array.isArray(saved)) {
      if (saved.server?.pid && alive(saved.server.pid) && await isOurServer(saved.server.pid))
        server = { ...saved.server, child: null };
      for (const o of saved.opened ?? []) opened.set(o.workspaceId, o);
    } else {
      for (const old of saved)
        if (old.pid && alive(old.pid) && await isOurServer(old.pid, "codium-server")) {
          log(`stopping an earlier per-workspace VS Code server (${old.name ?? old.pid})`);
          process.kill(old.pid, "SIGTERM");
        }
    }
  } catch {
  }
  if (server) {
    const pg = await run("/bin/ps", ["-o", "pgid=", "-p", String(server.pid)]).then((r) => Number(r.stdout.trim())).catch(() => 0);
    if (pg !== server.pid) {
      log("the VS Code server from an earlier version is replaced");
      server = null;
    }
  }
  await stopLeftovers(server ? server.pid : null);
  await refreshInstall();
  const local = await orca.settings.get("localBuild");
  if (install.status === "missing" && typeof local === "string" && existsSync(join(local, "bin", "codium-server"))) {
    await run("/bin/cp", ["-cR", local, install.dir]).catch((e) => log(`copy failed: ${e.message}`));
    await refreshInstall();
  }
  log(
    `Strukt Editor ready. Build ${install.status} (${install.version}). Orca CLI ${orcaCli() ?? "not found"}. Data in ${DATA}`
  );
  timers.add(setInterval(() => void sweep(), IDLE_CHECK_MS));
  timers.add(setInterval(() => void writeTheme().catch(() => void 0), 3e3));
  await writeTheme().catch(() => void 0);
}
__name(activate, "activate");
var timers = /* @__PURE__ */ new Set();
async function deactivate() {
  for (const t of timers) clearInterval(t);
  timers.clear();
}
__name(deactivate, "deactivate");
export {
  deactivate,
  activate as default
};
