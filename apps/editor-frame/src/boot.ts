import {
  initialize,
  getService,
  ICommandService,
  IConfigurationService,
  IEditorService,
  IFileService,
  INotificationService,
  IThemeService,
  ILifecycleService,
  LogLevel,
} from '@codingame/monaco-vscode-api';
import { LifecyclePhase } from '@codingame/monaco-vscode-api/vscode/vs/workbench/services/lifecycle/common/lifecycle';
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import type { ColorScheme } from '@codingame/monaco-vscode-api/vscode/vs/platform/theme/common/theme';
import editorWorkerUrl from '@codingame/monaco-vscode-api/workers/editor.worker?worker&url';
import textMateWorkerUrl from '@codingame/monaco-vscode-textmate-service-override/worker?worker&url';
import outputWorkerUrl from '@codingame/monaco-vscode-output-service-override/worker?worker&url';
import searchWorkerUrl from '@codingame/monaco-vscode-search-service-override/worker?worker&url';
import {
  HELLO_MESSAGE,
  frameSpaceId,
  isInsideFolder,
  parseConfigMessage,
  parseFrameConfig,
  workspaceUri,
  type FrameConfig,
} from '@strukt/editor/frame';
import { OPEN_VSX } from '@strukt/editor/pin';
import { SCM_DEFAULTS } from '@strukt/editor/workbench';
import { startAgentBars } from './agentBar';
import { applyChromeSizes } from './chrome';
import { matchAppDividers } from './dividers';
import { registerStruktExtension } from './extension';
import { reportEditorContext } from './context';
import { LAYOUT_DEFAULTS, reportEditorState } from './layout';
import { parseHostMessage } from './host';
import { bridgeNotices, parseNoticeAct, type NoticeAct } from './notices';
import { frameEvent, report } from './metrics';
import { themeColors, type ThemeMessage } from './theme';
import { setScmSpace } from './scm';
import { applyTerminalEnv } from './terminal';
import { routePushes } from './ship';
import { routeTerminals } from './terminalRoute';
import { workbenchServices } from './services';
import { ignoreCancellations } from './cancel';
import { applySnippet, applyUserFile, initUserData, shareUserData, writeSnippets } from './userData';
import './extensions';
import './style.css';

ignoreCancellations(window);

const workers: Record<string, string> = {
  editorWorkerService: editorWorkerUrl,
  TextMateWorker: textMateWorkerUrl,
  OutputLinkDetectionWorker: outputWorkerUrl,
  LocalFileSearchWorker: searchWorkerUrl,
};

window.MonacoEnvironment = {
  getWorkerUrl: (_moduleId: string, label: string) => workers[label] ?? editorWorkerUrl,
  getWorkerOptions: () => ({ type: 'module' }),
};

/**
 * The connection to the editor server. The app posts it to this frame's origin once the frame
 * asks (so the token is never in a URL or an attribute); the measurement harness passes it in
 * the fragment instead. Either way it stays in memory only.
 */
function frameConfig(): Promise<FrameConfig> {
  const hash = window.location.hash;
  if (new URLSearchParams(hash.replace(/^#/, '')).has('connectionToken')) {
    const config = parseFrameConfig(hash);
    window.history.replaceState(null, '', window.location.pathname);
    return Promise.resolve(config);
  }
  const spaceId = frameSpaceId(hash);
  if (!spaceId) return Promise.reject(new Error('The editor needs a space id.'));
  return new Promise((resolve) => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const config = parseConfigMessage(event.data);
      if (!config || config.spaceId !== spaceId) return;
      window.removeEventListener('message', onMessage);
      resolve(config);
    };
    window.addEventListener('message', onMessage);
    // Nothing secret in the hello, so any parent origin may read it; only the parent answers.
    window.parent.postMessage({ type: HELLO_MESSAGE, spaceId }, '*');
  });
}

const helloSpace = frameSpaceId(window.location.hash);
if (helloSpace) report(frameEvent(helloSpace, 'script'));
const config = await frameConfig();
// Inside Strukt: the workbench's toasts give way to the app's notices from the first paint.
if (window.parent !== window) document.documentElement.classList.add('strukt-hosted');
// The app's background until the workbench paints its own (style.css has One Dark Pro's).
if (config.background) {
  document.documentElement.style.background = config.background;
  document.body.style.background = config.background;
}
if (!helloSpace) report(frameEvent(config.spaceId, 'script'));

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  // Two frames: the first runs before paint, the second after the shown frame is on screen.
  requestAnimationFrame(() => requestAnimationFrame(() => report(frameEvent(config.spaceId, 'shown'))));
});
/** Runs a button you picked on one of the workbench's notices, shown by the app. */
let actOnNotice: (act: NoticeAct) => void = () => {};

window.addEventListener('message', (event) => {
  if (event.source !== window.parent) return;
  const act = parseNoticeAct(event.data);
  if (act) return actOnNotice(act);
  const message = parseHostMessage(event.data);
  if (!message) return;
  if (message.type === 'strukt-editor-shown') {
    requestAnimationFrame(() => requestAnimationFrame(() => report(frameEvent(config.spaceId, 'shown'))));
    return;
  }
  if (message.type === 'strukt-editor-user-snippet') {
    void ready
      .then(() => applySnippet(message.name, message.content))
      .catch((error: unknown) => report(frameEvent(config.spaceId, 'error', `snippets: ${String(error)}`)));
    return;
  }
  if (message.type === 'strukt-editor-user-file') {
    void ready
      .then(() => applyUserFile(message.file, message.content))
      .catch((error: unknown) => report(frameEvent(config.spaceId, 'error', `user data: ${String(error)}`)));
    return;
  }
  runHostCommand(message.command, message.args ?? []).catch((error: unknown) =>
    report(frameEvent(config.spaceId, 'error', `${message.command}: ${String(error)}`)),
  );
});

/**
 * Waits until the workbench can read a file of the space: right after it starts, its connection
 * to the editor server may not be up yet, and opening a file then shows "The editor could not be
 * opened" instead of waiting. Gives up after 15 s, or at once for a file that isn't there, and lets the open say why.
 */
async function whenReadable(resource: URI): Promise<void> {
  const lifecycle = await getService(ILifecycleService);
  await lifecycle.when(LifecyclePhase.Restored);
  const files = await getService(IFileService);
  const until = Date.now() + 15_000;
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  while (Date.now() < until) {
    // Not `canHandleResource`: it waits for the extensions to start, which can take long.
    if (files.hasProvider(resource)) {
      try {
        const read = await Promise.race([
          files.stat(resource).then(() => true),
          pause(2_000).then(() => false),
        ]);
        if (read) return;
      } catch (error) {
        // A file that isn't there: the open says so now. Anything else: not connected yet.
        if ((error as { fileOperationResult?: number }).fileOperationResult === 1) return;
      }
    }
    await pause(150);
  }
}

/**
 * Runs a host command once the workbench is up. `vscode.open` takes a path inside the space and,
 * optionally, a line to put the cursor on (a review comment's line).
 */
async function runHostCommand(command: string, args: unknown[]): Promise<void> {
  await ready;
  const commands = await getService(ICommandService);
  if (command === 'vscode.open') {
    const [path, line] = args;
    if (typeof path !== 'string' || !isInsideFolder(config.folder, path)) return;
    const resource = URI.parse(workspaceUri({ ...config, folder: path }));
    await whenReadable(resource);
    if (typeof line === 'number' && Number.isInteger(line) && line > 0) {
      const editors = await getService(IEditorService);
      await editors.openEditor({
        resource,
        options: { selection: { startLineNumber: line, startColumn: 1 }, revealIfOpened: true },
      });
      return;
    }
    await commands.executeCommand(command, resource);
    return;
  }
  await commands.executeCommand(command);
}

/**
 * The theme bridge: the app's colors follow the workbench's theme. Sent now and on every
 * theme or editor font change, only to the parent page.
 */
async function shareTheme(): Promise<void> {
  if (window.parent === window) return;
  const themes = await getService(IThemeService);
  const configuration = await getService(IConfigurationService);
  const send = () => {
    const theme = themes.getColorTheme();
    // A placeholder theme (the workbench's own is still loading) is not sent: the app would
    // take its colors for a moment.
    if ((theme as { isLoaded?: boolean }).isLoaded === false) return;
    const message: ThemeMessage = {
      type: 'strukt-editor-theme',
      colors: themeColors((key) => theme.getColor(key)?.rgba),
    };
    const codeFont = configuration.getValue<string>('editor.fontFamily');
    if (typeof codeFont === 'string' && codeFont.trim()) message.codeFont = codeFont;
    // Its name in your settings, so the app knows these colors are the theme it chose.
    const name = (theme as { settingsId?: unknown }).settingsId;
    if (typeof name === 'string' && name) message.name = name;
    window.parent.postMessage(message, '*');
  };
  send();
  themes.onDidColorThemeChange(send);
  configuration.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('editor.fontFamily')) send();
  });
}

/**
 * Inside Strukt, the workbench's notifications and status messages go to the app, which shows
 * them as its own notices; the workbench's toasts are hidden (style.css).
 */
async function shareNotices(): Promise<void> {
  if (window.parent === window) return;
  const service = (await getService(INotificationService)) as unknown as {
    model?: Parameters<typeof bridgeNotices>[0];
  };
  if (!service.model) return document.documentElement.classList.remove('strukt-hosted');
  actOnNotice = bridgeNotices(service.model, (message) => window.parent.postMessage(message, '*'));
}

// Registered before the workbench starts, so it is part of the first extension scan.
const strukt = registerStruktExtension();

let markReady: () => void = () => {};
const ready = new Promise<void>((resolve) => (markReady = resolve));

const container = document.getElementById('workbench');
if (!container) throw new Error('The editor page is missing its container.');

try {
  // Your settings, keybindings and snippets (the same in every space) before the workbench reads them.
  await initUserData(config.userData);
  // Strukt's row heights, so the tab row lines up with the app beside the frame.
  applyChromeSizes();
  // Source Control names the space's repository by its title.
  setScmSpace({
    folder: config.folder,
    ...(config.title ? { title: config.title } : {}),
    ...(config.branch ? { branch: config.branch } : {}),
  });
  await initialize(workbenchServices(), container, {
    remoteAuthority: config.remoteAuthority,
    connectionToken: config.connectionToken,
    enableWorkspaceTrust: false,
    workspaceProvider: {
      trusted: true,
      workspace: { folderUri: URI.parse(workspaceUri(config)) },
      open: async () => false,
    },
    developmentOptions: { logLevel: LogLevel.Warning },
    // Start in the app's current theme until the workbench's own has loaded (no light flash).
    ...(config.initialTheme
      ? {
          initialColorTheme: {
            themeType: config.initialTheme.type as ColorScheme,
            colors: config.initialTheme.colors,
          },
        }
      : {}),
    productConfiguration: {
      nameShort: 'Strukt',
      nameLong: 'Strukt',
      ...(config.commit ? { commit: config.commit } : {}),
      extensionsGallery: OPEN_VSX,
    },
    configurationDefaults: {
      'window.title': '${rootName}${separator}${activeEditorShort}',
      'workbench.startupEditor': 'none',
      'extensions.autoCheckUpdates': false,
      'telemetry.telemetryLevel': 'off',
      // Your settings usually name the theme: imported, or One Dark Pro Night Flat, which the
      // daemon installs on the first start. Offline, the built-in dark theme stands in.
      'workbench.colorTheme': 'Default Dark Modern',
      // One repository in Source Control, and pushes through Strukt.
      ...SCM_DEFAULTS,
      // The mock's editor has no minimap; yours can turn it back on.
      'editor.minimap.enabled': false,
      // The default file icons announce each new version in a popup; Strukt updates them quietly.
      'vsicons.dontShowNewVersionMessage': true,
      // Strukt's own activity and status bars stand in for VS Code's (D4.6).
      ...LAYOUT_DEFAULTS,
    },
  });
  // Before any terminal starts: the space's port and markers for every terminal (R3-4).
  await applyTerminalEnv(config.terminalEnv).catch((error: unknown) =>
    console.warn('[strukt-editor] terminal environment:', error),
  );
  report(frameEvent(config.spaceId, 'initialized'));
  await routePushes();
  // The workbench's terminal commands open the space's terminal dock (ADR 0064).
  await routeTerminals();
  markReady();
  void writeSnippets().catch((error: unknown) => console.warn('[strukt-editor] snippets:', error));
  void reportEditorState().catch((error: unknown) => console.warn('[strukt-editor] editor state:', error));
  void reportEditorContext(config.folder).catch((error: unknown) =>
    console.warn('[strukt-editor] editor context:', error),
  );
  const paintBars = await startAgentBars(config.folder);
  strukt
    .start({ folder: config.folder, onChanges: paintBars })
    .then(() => console.info('[strukt-editor] strukt-vscode started'))
    // The workbench works without it; say why in the frame's console.
    .catch((error: unknown) => console.warn('[strukt-editor] strukt-vscode did not start:', error));
  await matchAppDividers();
  await shareNotices();
  await shareTheme();
  await shareUserData();
  const lifecycle = await getService(ILifecycleService);
  await lifecycle.when(LifecyclePhase.Restored);
  report(frameEvent(config.spaceId, 'restored'));
  await lifecycle.when(LifecyclePhase.Eventually);
  report(frameEvent(config.spaceId, 'eventually'));
} catch (error) {
  report(frameEvent(config.spaceId, 'error', error instanceof Error ? error.message : String(error)));
  throw error;
}
