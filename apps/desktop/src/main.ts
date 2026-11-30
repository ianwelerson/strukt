import {
  app,
  autoUpdater,
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  powerMonitor,
  session,
  shell,
  systemPreferences,
  Tray,
  type MessageBoxOptions,
} from 'electron';
import {
  readLoginShellPath,
  routeFromLaunchInfo,
  safeLink,
  safeRoute,
  struktHome,
  type AppCommand,
} from '@strukt/shared';
import {
  connectEngine,
  disconnectEngine,
  engineRunner,
  engineQuery,
  engineStatus,
  engineWrite,
  reportPower,
  reportPresence,
  setPresenceSource,
  findReposIn,
  codeFolderRepos,
  addProjectFolderIn,
  rememberTargetFolder,
  hasRunningWork,
  inspectChosenRepo,
  inspectFoundRepo,
  jobTerminalScript,
  setProjectLogo,
  onEngineConnected,
  onEngineEvent,
  attachTerminal,
  pauseEverything,
  restartEngine,
  canRestartEngine,
  engineHealth,
  engineProblem,
  onEngineStatus,
  onEngineWrite,
  pushMacEvents,
} from './engine';
import { macCalendars } from '@strukt/native-darwin/calendar';
import { createMacCalendarBridge, createMenuBarNext, joinable, meetingRefOf, type nextThing } from './today';
import { handshakeQuestion, readAppBuild, reconcileEngine } from './handshake';
import { createUpdater, updateMode, type Updater } from './updates';
import { bundleOf, cleanLeftovers, createSelfInstaller } from './selfUpdate';
import { createWhatsNew } from './whatsNew';
import { cliLinkStatus, installCliLink, removeCliLink, type CliLinkDeps } from './cliLink';
import { homedir } from 'node:os';
import { askBeforeQuit, PRIVACY_PANES } from './quit';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { terminalScript } from './terminalCommands';
import {
  currentRehPort,
  editorFrameRoot,
  openEditor,
  registerEditorScheme,
  serveEditorFrames,
} from './editor';
import { menuTemplate } from './menu';
import { createNotificationClicks } from './notificationClicks';
import { notifyRequestFrom, runNotifyHelper } from './notifyHelper';
import { startPreviewIfAsked } from './preview';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  isAllowedNavigation,
  isAllowedPermission,
  isAllowedSubframe,
  responseHeaders,
  secureWebPreferences,
  usesLoginKeychain,
} from './security';

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string;

const devUrl =
  typeof MAIN_WINDOW_VITE_DEV_SERVER_URL === 'string' ? MAIN_WINDOW_VITE_DEV_SERVER_URL : undefined;

/** Started by the daemon only to show a notification while Strukt is closed (ADR 0018). */
const notifyOnly = notifyRequestFrom(process.argv);
/** The screen to open on: a notification clicked while Strukt was closed (ADR 0023). Read once. */
let launchRoute: string | undefined;
// macOS starts the app with the click as its launch info; its identifier carries the route.
app.once('ready', (_event, launchInfo) => {
  launchRoute ??= routeFromLaunchInfo(launchInfo);
});

let tray: Tray | undefined;
/** This run is a dev preview with a copy of your data (D17.5). */
let previewRun = false;

// Editor frames are served on their own privileged scheme (ADR 0004). Must run before ready.
registerEditorScheme();
// Only the default data folder reads Chromium's key from your Keychain (see usesLoginKeychain).
if (!usesLoginKeychain(struktHome())) app.commandLine.appendSwitch('use-mock-keychain');

/** Sends a menu command to the focused window, opening one if none is open. */
function sendCommand(command: AppCommand) {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? createWindow();
  win.show();
  win.webContents.send('strukt:command', command);
}

/** Assets ship next to the app in production and live in ./assets during development. */
const assetPath = (name: string) =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'assets', name)
    : path.join(__dirname, '../../assets', name);

/** The bundled daemon, CLI and launcher (scripts/build-runtime.mjs); only a packaged app has them. */
const runtimePath = (...parts: string[]) => path.join(process.resourcesPath, 'runtime', ...parts);

/** This app's build (version, commit, signed, update feed), from the bundled runtime. */
const appBuild = () =>
  readAppBuild(app.isPackaged ? runtimePath('package.json') : undefined, app.getVersion());
let updater: Updater | undefined;

/** Your terminal's PATH (the login shell's), to tell whether ~/.local/bin is on it. Read once. */
let loginPath: Promise<string> | undefined;
const terminalPath = () =>
  (loginPath ??= readLoginShellPath(process.env).then((path) => path ?? process.env.PATH ?? ''));
const cliLinkDeps = async (): Promise<CliLinkDeps> => ({
  home: homedir(),
  launcher: app.isPackaged ? runtimePath('bin', 'strukt') : undefined,
  pathEnv: await terminalPath(),
});

/** Brings the app forward on a notification's screen (a new window reads it when it loads). */
function openRoute(route: unknown) {
  const r = safeRoute(route);
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) {
    if (r) launchRoute = r;
    createWindow();
    return;
  }
  win.show();
  if (r) win.webContents.send('strukt:navigate', r);
}

/**
 * Clicks on Strukt's notifications open their screen: the app's own, and the ones an earlier run
 * or the engine's helper left in Notification Center (ADR 0023).
 */
const notificationClicks = createNotificationClicks({
  create: ({ id, title, body, actions }) =>
    new Notification({
      id,
      title,
      body,
      silent: false,
      ...(actions ? { actions: actions.map((text) => ({ type: 'button' as const, text })) } : {}),
    }),
  delivered: () => (process.platform === 'darwin' ? Notification.getHistory() : Promise.resolve([])),
  open: openRoute,
});

/** One macOS notification from the engine; clicking it opens the app on its screen. */
function showNotification(data: Record<string, unknown>) {
  if (!Notification.isSupported()) return;
  const title = typeof data.title === 'string' ? data.title.slice(0, 200) : '';
  if (!title) return;
  const body = typeof data.body === 'string' ? data.body.slice(0, 500) : '';
  const route = safeRoute(data.route);
  const meeting = meetingRefOf(route);
  notificationClicks.show({
    title,
    body,
    ...(route ? { route } : {}),
    // A meeting alert (D36.16): Join opens its link from your press, Prep opens its page.
    ...(meeting
      ? {
          actions: [
            { label: 'Join', run: () => void joinMeeting(meeting) },
            { label: 'Prep', run: () => openRoute(route) },
          ],
        }
      : {}),
  });
}

/** Opens a meeting's link: only https to a meeting service, or a meeting app's own scheme. */
async function joinMeeting(ref: string) {
  const prep = (await engineQuery('meetings.context', { uid: ref }).catch(() => null)) as {
    event?: { joinUrl?: string };
  } | null;
  const url = joinable(prep?.event?.joinUrl);
  if (url) await shell.openExternal(url);
  else openRoute(`meeting/${ref}`);
}

/** The calendars on this Mac (D36.14): read here, where the Calendar permission is, handed to the engine. */
const macCalendarBridge = createMacCalendarBridge({
  addon: macCalendars(
    app.isPackaged
      ? runtimePath('build', 'Release', 'strukt_calendar.node')
      : path.join(app.getAppPath(), '../../packages/native-darwin/build/Release/strukt_calendar.node'),
  ),
  sources: async () =>
    (await engineQuery('calendar.list', undefined).catch(() => null)) as
      { kind: string; calendars: string[]; enabled: boolean }[] | null,
  push: (input) => pushMacEvents(input),
});

/** What's next in the menu bar (D36.16), while Today and its setting are on. */
let menuBarOn = false;
const menuBarNext = createMenuBarNext({
  enabled: () => menuBarOn,
  read: async () => (await engineQuery('today.view', undefined)) as Parameters<typeof nextThing>[0],
  setTitle: (title) => tray?.setTitle(title ? ` ${title}` : ''),
});
/** Reads whether Today and the menu bar's next thing are on, then starts or stops what they need. */
async function refreshToday() {
  const s = (await engineQuery('settings.get', {}).catch(() => null)) as Record<string, unknown> | null;
  const today = s?.['features.today'] === true;
  menuBarOn = today && s?.['today.menuBarNext'] !== false;
  todayFocusOn = today;
  menuBarNext.poke();
  if (today) macCalendarBridge.start();
  else macCalendarBridge.stop();
  createTray();
}

function createTray() {
  if (!tray) {
    const icon = nativeImage.createFromPath(assetPath('trayTemplate.png'));
    icon.setTemplateImage(true);
    tray = new Tray(icon);
    tray.setToolTip('Strukt');
  }
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Strukt', click: () => (BrowserWindow.getAllWindows()[0] ?? createWindow()).show() },
      { label: 'New space', click: () => sendCommand('newSpace') },
      // Today (D36.17): focus from the menu bar.
      ...(menuBarOn || todayFocusOn
        ? ([
            { type: 'separator' },
            { label: 'Today', click: () => openRoute('home') },
            {
              label: 'Focus for 25 min',
              click: () => void engineWrite('focus.start', { minutes: 25 }).catch(() => undefined),
            },
            {
              label: 'Focus for 50 min',
              click: () => void engineWrite('focus.start', { minutes: 50 }).catch(() => undefined),
            },
            { label: 'End focus', click: () => void engineWrite('focus.stop', {}).catch(() => undefined) },
          ] as const)
        : []),
      { type: 'separator' },
      { role: 'quit' },
    ]),
  );
}
/** Today is on, so the tray offers focus even with the menu bar's next thing off. */
let todayFocusOn = false;

/** The app's page in a built app. */
const rendererIndex = () => path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`);

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 860,
    minHeight: 600,
    title: previewRun ? 'Strukt Preview' : 'Strukt',
    titleBarStyle: 'hiddenInset',
    // Centered in the app's 40 px title row (--h-title): 12 px lights, 14 px from the top.
    trafficLightPosition: { x: 16, y: 14 },
    backgroundColor: '#16191d',
    show: false,
    webPreferences: {
      ...secureWebPreferences(path.join(__dirname, 'preload.cjs')),
      // The preload tells the window it is a preview (its badge); nothing else is passed.
      ...(previewRun || process.env.STRUKT_PREVIEW === '1'
        ? { additionalArguments: ['--strukt-preview'] }
        : {}),
    },
  });
  win.once('ready-to-show', () => win.show());
  // Links leave the app only for the default browser, and only http(s) URLs with a host and
  // no credentials (dashboard links to items included).
  win.webContents.setWindowOpenHandler(({ url }) => {
    const safe = safeLink(url);
    if (safe) void shell.openExternal(safe);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url, { devServerUrl: devUrl, rendererUrl: pathToFileURL(rendererIndex()).href }))
      event.preventDefault();
  });
  // Sub-frames are editor frames only; they can't navigate anywhere else.
  win.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && !isAllowedSubframe(event.url)) event.preventDefault();
  });
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(rendererIndex());
  return win;
}

/**
 * Posts the daemon's notification as Strukt's and ends at once (ADR 0023). A click goes to the
 * app, which reads the route from the notification itself.
 */
const helperNotes: Notification[] = [];
function startNotifyHelper() {
  app.setActivationPolicy('accessory');
  app.dock?.hide();
  runNotifyHelper(notifyOnly ?? null, {
    post(n, id, { onPosted, onFailed }) {
      if (!Notification.isSupported()) return false;
      const note = new Notification({ id, title: n.title, body: n.body ?? '', silent: false });
      // Held until the helper ends, so it can't be collected (and taken back) before it posts.
      helperNotes.push(note);
      note.once('show', onPosted);
      note.once('failed', onFailed);
      note.show();
      return true;
    },
    // A normal quit takes back the notifications this process posted, which would leave nothing
    // in Notification Center to click. The helper holds nothing else, so it ends at once.
    leave: () => process.kill(process.pid, 'SIGKILL'),
    quit: () => app.exit(0),
    setTimer: (fn, ms) => void setTimeout(fn, ms),
  });
}

app.whenReady().then(() => {
  if (notifyOnly !== undefined) return startNotifyHelper();
  // Notifications left in Notification Center by an earlier run or the engine's helper: picked
  // up now, and each time the app connects to an engine again (the helper posts only while no
  // app is connected).
  const adopt = () =>
    void notificationClicks.adopt().then((n) => {
      if (n) console.log(`[strukt] picked up ${n} notification(s) from Notification Center`);
    });
  adopt();
  onEngineConnected(adopt);
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: responseHeaders(
        { url: details.url, frameUrl: details.frame?.url, responseHeaders: details.responseHeaders },
        { devServerUrl: devUrl, rehPort: currentRehPort() },
      ),
    });
  });
  // Everything is denied, except clipboard access for editor frames (paste in the editor).
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(isAllowedPermission(permission, details.requestingUrl)),
  );
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    isAllowedPermission(permission, requestingOrigin),
  );
  serveEditorFrames(
    session.defaultSession,
    editorFrameRoot(app.isPackaged, process.resourcesPath, __dirname),
    devUrl,
  );
  // The About panel from the app menu says who made Strukt, as Settings › Advanced › About does.
  app.setAboutPanelOptions({ credits: 'Created by Ian Welerson (ianwelerson.com)' });
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(app.name, sendCommand)));
  // Only our own windows may set the Dock badge.
  ipcMain.on('strukt:badge', (event, count: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return;
    const n = Math.max(0, Math.floor(Number(count) || 0));
    app.dock?.setBadge(n ? String(n) : '');
  });
  // The renderer reads from the engine through the main process; it never sees the daemon's token.
  ipcMain.handle('strukt:engine-status', (event) =>
    BrowserWindow.fromWebContents(event.sender) ? engineStatus() : 'offline',
  );
  // Every change goes to the windows as it happens: lost, looking for it, back.
  onEngineStatus((status) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('strukt:engine-status', status);
  });
  // The Engine not running screen: what went wrong, where the log is, and Retry (which may start it).
  ipcMain.handle('strukt:engine-problem', (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    return engineProblem();
  });
  ipcMain.handle('strukt:engine-retry', (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    return connectEngine();
  });
  // Local diagnostics: the app's processes by type (memory and CPU), numbers only.
  ipcMain.handle('strukt:app-metrics', (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    const byType = new Map<string, { type: string; count: number; bytes: number; cpu: number }>();
    for (const m of app.getAppMetrics()) {
      const row = byType.get(m.type) ?? { type: m.type, count: 0, bytes: 0, cpu: 0 };
      row.count++;
      // workingSetSize is in kilobytes.
      row.bytes += Math.round(m.memory.workingSetSize * 1024);
      row.cpu = Math.round((row.cpu + m.cpu.percentCPUUsage) * 10) / 10;
      byType.set(m.type, row);
    }
    return [...byType.values()];
  });
  ipcMain.handle('strukt:query', (event, path: unknown, input: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    return engineQuery(path, input);
  });
  ipcMain.handle('strukt:write', (event, path: unknown, input: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    return engineWrite(path, input);
  });
  // The folder comes from the native picker here, never from the window.
  ipcMain.handle('strukt:choose-repo', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw new Error('Not an app window.');
    const picked = await dialog.showOpenDialog(win, {
      title: 'Add a project',
      buttonLabel: 'Add this repo',
      message: "Pick a git repo's top folder.",
      properties: ['openDirectory'],
    });
    const folder = picked.canceled ? undefined : picked.filePaths[0];
    return folder ? inspectChosenRepo(folder) : null;
  });
  // Setup's code folder: picked here; only repos found in it can be looked at afterwards.
  ipcMain.handle('strukt:choose-code-folder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw new Error('Not an app window.');
    const picked = await dialog.showOpenDialog(win, {
      title: 'Where is your code?',
      buttonLabel: 'Use this folder',
      message: 'Strukt finds the git repos in this folder.',
      properties: ['openDirectory'],
    });
    const folder = picked.canceled ? undefined : picked.filePaths[0];
    return folder ? findReposIn(folder) : null;
  });
  // One more folder to look for projects in: picked here, never a path from the window.
  ipcMain.handle('strukt:add-project-folder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw new Error('Not an app window.');
    const picked = await dialog.showOpenDialog(win, {
      title: 'Add a project folder',
      buttonLabel: 'Look in this folder',
      message: 'Strukt also finds the git repos in this folder.',
      properties: ['openDirectory'],
    });
    const folder = picked.canceled ? undefined : picked.filePaths[0];
    return folder ? addProjectFolderIn(folder) : null;
  });
  // Where a clone or a new project goes: picked here, so the engine only writes where you chose.
  ipcMain.handle('strukt:choose-target-folder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw new Error('Not an app window.');
    const picked = await dialog.showOpenDialog(win, {
      title: 'Where should it go?',
      buttonLabel: 'Use this folder',
      message: 'Strukt makes the new project folder in here.',
      properties: ['openDirectory', 'createDirectory'],
    });
    const folder = picked.canceled ? undefined : picked.filePaths[0];
    if (!folder) return null;
    rememberTargetFolder(folder);
    return folder;
  });
  // Setup's suggested code folder (~/Workspace, ~/Code…), used without the folder dialog. The
  // engine names the folder; the window only says yes.
  ipcMain.handle('strukt:use-suggested-folder', async (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    const state = (await engineQuery('setup.state', undefined)) as {
      codeFolder: string;
      suggestedFolder: string;
    };
    const folder = state.codeFolder || state.suggestedFolder;
    return folder ? findReposIn(folder) : null;
  });
  // A project's logo: the image comes from the file dialog here, never a path from the window.
  ipcMain.handle('strukt:choose-project-logo', async (event, projectId: unknown, reset: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) throw new Error('Not an app window.');
    if (typeof projectId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(projectId))
      throw new Error('Bad project.');
    if (reset === true) return setProjectLogo(projectId, null);
    // It opens in the repo: an image already there is used where it is, by its path.
    const listed = (await engineQuery('projects.list', undefined).catch(() => [])) as {
      id: string;
      repoPath: string;
      appPath: string;
    }[];
    const project = listed.find((p) => p.id === projectId);
    const picked = await dialog.showOpenDialog(win, {
      title: 'Choose a logo',
      ...(project
        ? {
            defaultPath:
              project.appPath === '.' ? project.repoPath : path.join(project.repoPath, project.appPath),
          }
        : {}),
      buttonLabel: 'Use this image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'svg', 'jpg', 'jpeg', 'webp', 'ico'] }],
    });
    const file = picked.canceled ? undefined : picked.filePaths[0];
    return file ? setProjectLogo(projectId, file) : null;
  });
  // Add a project: the repos in the code folder setup saved, read by the engine, not the window.
  ipcMain.handle('strukt:code-repos', (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    return codeFolderRepos();
  });
  ipcMain.handle('strukt:inspect-repo', (event, repoPath: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    return inspectFoundRepo(repoPath);
  });
  ipcMain.handle('strukt:permissions', (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    return {
      screen: process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'unknown',
    };
  });
  ipcMain.handle('strukt:open-privacy', async (event, pane: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    const which = pane === 'notifications' ? 'notifications' : pane === 'calendars' ? 'calendars' : 'screen';
    // macOS lists an app under Screen Recording only after it asks to capture once. A 1-pixel
    // request adds Strukt to the list (and shows the system question) before the pane opens.
    if (which === 'screen' && process.platform === 'darwin')
      await desktopCapturer
        .getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
        .catch(() => undefined);
    return shell.openExternal(PRIVACY_PANES[which]);
  });
  // The calendars on this Mac: asked only from your click on Use calendars on this Mac.
  ipcMain.handle('strukt:mac-calendars', async (event, action: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    if (action === 'request') await macCalendarBridge.requestAccess();
    else if (action === 'sync') await macCalendarBridge.sync().catch(() => undefined);
    const authorization = macCalendarBridge.authorization();
    return {
      authorization,
      calendars: authorization === 'authorized' ? macCalendarBridge.calendars() : [],
      available: process.platform === 'darwin' && authorization !== 'restricted',
    };
  });
  /** Writes a script to a .command file of its own (named by a checked id) and opens it in Terminal. */
  async function openInTerminal(name: string, script: string): Promise<void> {
    const dir = path.join(app.getPath('temp'), 'strukt-terminal');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${name}.command`);
    writeFileSync(file, `#!/bin/zsh -l\n${script}\n`, { mode: 0o700 });
    chmodSync(file, 0o700);
    const error = await shell.openPath(file);
    if (error) throw new Error(`Couldn't open Terminal: ${error}`);
  }
  // Opens Terminal on one fixed command you finish there yourself (signing in to the GitHub CLI).
  // Only these commands; nothing from the window reaches a shell.
  ipcMain.handle('strukt:open-terminal', async (event, what: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    const script = terminalScript(what);
    if (!script) throw new Error('Strukt has no such command.');
    await openInTerminal(String(what), script);
  });
  // A clone or starter you finish by hand: the command comes from the engine's record of it.
  ipcMain.handle('strukt:open-job-terminal', async (event, jobId: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    const script = await jobTerminalScript(jobId);
    await openInTerminal(String(jobId), script);
  });
  // The strukt command: its link at ~/.local/bin/strukt. Linking and removing follow a confirm
  // in the window (setup's step, Settings › Advanced).
  ipcMain.handle('strukt:cli-link', async (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    return cliLinkStatus(await cliLinkDeps());
  });
  ipcMain.handle('strukt:cli-link-set', async (event, on: unknown, confirmed: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    if (confirmed !== true) throw new Error('Confirm first.');
    const deps = await cliLinkDeps();
    return on === true ? installCliLink(deps) : removeCliLink(deps);
  });
  // Settings › Advanced › Restart the engine, after the window's confirm when work runs.
  ipcMain.handle('strukt:engine-restart', async (event, confirmed: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    if (confirmed !== true) throw new Error('Confirm first.');
    return restartEngine();
  });
  // What's new: the running version's notes, shown once after an update (bundled ones otherwise).
  const whatsNew = createWhatsNew(path.join(app.getPath('userData'), 'whats-new.json'), app.getVersion());
  // The route Strukt was opened on, given to the first window that asks.
  ipcMain.handle('strukt:launch-route', (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    const r = launchRoute ?? null;
    launchRoute = undefined;
    return r;
  });
  ipcMain.handle('strukt:whats-new', (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    return whatsNew.read();
  });
  // Updates (D19.2, ADR 0025): Squirrel.Mac in signed builds, Strukt's own in unsigned ones.
  ipcMain.handle('strukt:updates', (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    return updater?.status();
  });
  ipcMain.handle('strukt:updates-check', (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    return updater?.check();
  });
  // Restart to update: the quit flow's question first when work runs. The engine keeps running
  // through the install; the new app restarts it as its own build once it is idle (handshake).
  ipcMain.handle('strukt:updates-install', async (event, confirmed: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    if (confirmed !== true) throw new Error('Confirm first.');
    if (!updater || updater.status().state !== 'ready') return false;
    if (!(await askToQuit())) return false;
    quitDecided = true;
    const installed = await updater.install();
    // A swap that failed leaves this version running. Settings then offers the download.
    if (!installed) quitDecided = false;
    return installed;
  });
  // Download the update: the site's newest DMG for this Mac, when this copy can't install it.
  ipcMain.handle('strukt:updates-download', async (event) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    const page = updater?.downloadPage();
    if (page) await shell.openExternal(page);
  });
  // Engine events go to every app window as they happen; notifications become macOS ones. The
  // daemon sends them only while Settings › Notifications is on.
  onEngineEvent((e) => {
    // One the engine posted itself (no app was connected then) arrives late when the event
    // stream caught up after a reconnect: it is already on screen.
    if (e.type === 'notification.sent')
      return e.data.appShows === false ? undefined : showNotification(e.data);
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('strukt:event', e);
  });
  // A space's terminals stream to the window that attached (ADR 0064), until it detaches or closes.
  // Streams are per window: one window can never stop another's.
  const terminalStreams = new Map<number, Map<string, () => void>>();
  const streamsOf = (sender: Electron.WebContents) => {
    let streams = terminalStreams.get(sender.id);
    if (!streams) {
      const mine = new Map<string, () => void>();
      streams = mine;
      terminalStreams.set(sender.id, mine);
      // One listener per window, however many terminals it attaches.
      sender.once('destroyed', () => {
        for (const stop of mine.values()) stop();
        terminalStreams.delete(sender.id);
      });
    }
    return streams;
  };
  ipcMain.on(
    'strukt:terminal-attach',
    (event, key: unknown, spaceId: unknown, id: unknown, from: unknown) => {
      if (!BrowserWindow.fromWebContents(event.sender) || typeof key !== 'string' || key.length > 64) return;
      if (typeof spaceId !== 'string' || typeof id !== 'string' || typeof from !== 'number') return;
      const sender = event.sender;
      const streams = streamsOf(sender);
      streams.get(key)?.();
      const stop = attachTerminal(spaceId, id, from, (chunk) => {
        if (!sender.isDestroyed()) sender.send('strukt:terminal-data', key, chunk);
      });
      streams.set(key, stop);
    },
  );
  ipcMain.on('strukt:terminal-detach', (event, key: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender) || typeof key !== 'string') return;
    const streams = terminalStreams.get(event.sender.id);
    streams?.get(key)?.();
    streams?.delete(key);
  });
  ipcMain.handle('strukt:editor-open', (event, spaceId: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) throw new Error('Not an app window.');
    if (typeof spaceId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(spaceId))
      throw new Error('Not a space id.');
    return openEditor(spaceId);
  });
  // The daemon this app starts when none runs: the bundled one in a packaged app, the source
  // under `pnpm dev`. STRUKT_DAEMON_ENTRY points elsewhere (tests).
  const daemonEntry =
    process.env.STRUKT_DAEMON_ENTRY ??
    (app.isPackaged
      ? runtimePath('dist', 'daemon.mjs')
      : devUrl
        ? path.join(__dirname, '../../../daemon/src/main.ts')
        : undefined);
  // The editor server tarball ships inside the app; the daemon installs it from there.
  if (app.isPackaged)
    process.env.STRUKT_EDITOR_SERVER_DIR ??= path.join(process.resourcesPath, 'editor-server');
  const build = appBuild();
  // Dev preview (D17.5): a development build may run with a copy of your data, then connects there.
  void startPreviewIfAsked({ packaged: app.isPackaged, env: process.env })
    .catch(() => false)
    .then((on) => {
      previewRun = on;
      if (on) app.setName('Strukt Preview');
      // The window opens once it is known whether it is a preview (its title and badge).
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      const bundle = app.isPackaged ? bundleOf(process.execPath) : null;
      // What an interrupted update swap left next to the app.
      if (bundle && !build.signed) cleanLeftovers(bundle);
      updater = createUpdater({
        updates: updateMode({
          packaged: app.isPackaged,
          signed: build.signed,
          updateUrl: build.updateUrl,
          testFeed: build.testFeed,
          preview: on,
          platform: process.platform,
          arch: process.arch,
          version: app.getVersion(),
          appPath: app.getAppPath(),
          env: process.env,
        }),
        current: app.getVersion(),
        onDownloaded: (version, notes) => whatsNew.downloaded(version, notes),
        autoUpdater: () => autoUpdater,
        selfInstaller: () => createSelfInstaller({ bundle, origin: build.updateUrl ?? '' }),
        // The swapped-in app opens as this one quits. The engine keeps running, and the new
        // app's handshake restarts it as its own build.
        relaunch: () => {
          app.relaunch();
          app.quit();
        },
        log: (message) => console.log(`[strukt] ${message}`),
      });
      updater.start();
      return connectEngine(daemonEntry, engineRunner(app.isPackaged, process.resourcesPath));
    })
    // The version handshake (D19.2): an engine of another build is restarted as this app's,
    // at once when idle, after asking when work runs.
    .then((status) =>
      status === 'connected'
        ? reconcileEngine({
            app: build,
            health: engineHealth,
            restart: restartEngine,
            canRestart: canRestartEngine(),
            ask: async (match, daemon) =>
              (await showDialog(handshakeQuestion(build, daemon, match))).response === 1
                ? 'now'
                : 'when-idle',
            log: (message) => console.log(`[strukt] ${message}`),
            cancelled: () => quitDecided,
          })
        : status,
    )
    .catch((error: unknown) =>
      console.error('[strukt] engine handshake:', error instanceof Error ? error.message : error),
    );
  // Presence for the time sheet: the Mac's idle time and whether Strukt has focus, every 30 s.
  setPresenceSource(() => ({
    idleMs: Math.round(powerMonitor.getSystemIdleTime() * 1000),
    focused: BrowserWindow.getFocusedWindow() !== null,
  }));
  // A beat that finds the engine gone has the link look for it again; the window hears the status.
  setInterval(
    () =>
      void reportPresence().catch((error: unknown) =>
        console.warn('[strukt] presence:', error instanceof Error ? error.message : error),
      ),
    30_000,
  ).unref();
  // Sleep and wake: the engine stops calls in flight before the sleep and checks the connection
  // after it, so nothing waits minutes for a connection that went away (F-006).
  const power = (state: 'suspend' | 'resume') => () =>
    void reportPower(state).catch((error: unknown) =>
      console.warn(`[strukt] ${state}:`, error instanceof Error ? error.message : error),
    );
  powerMonitor.on('suspend', power('suspend'));
  powerMonitor.on('resume', power('resume'));
  createTray();
  // Today: the menu bar's next thing and the Mac's calendars follow the feature and its settings.
  onEngineConnected(() => void refreshToday());
  onEngineWrite((path) => {
    if (
      path === 'features.set' ||
      path === 'settings.set' ||
      path.startsWith('today.') ||
      path.startsWith('calendar.')
    )
      void refreshToday();
  });
  onEngineEvent((e) => {
    if (
      e.type === 'today.plan_approved' ||
      e.type === 'calendar.synced' ||
      e.type === 'focus.started' ||
      e.type === 'focus.ended'
    )
      menuBarNext.poke();
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

/** A native dialog on the focused window (or on its own when none is open). */
const showDialog = (options: MessageBoxOptions) => {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
};

// Quitting with work going asks first: pause everything, keep it working, or cancel (D17.5).
let quitDecided = false;
const askToQuit = () => askBeforeQuit({ runningWork: hasRunningWork, pauseEverything, show: showDialog });
app.on('before-quit', (event) => {
  if (quitDecided || notifyOnly !== undefined) return;
  event.preventDefault();
  void askToQuit().then((quit) => {
    if (!quit) return;
    quitDecided = true;
    app.quit();
  });
});

app.on('will-quit', () => {
  // Closing the app disconnects; the daemon keeps working.
  void disconnectEngine();
});

app.on('window-all-closed', () => {
  // On macOS the app stays alive; the daemon keeps working either way.
  if (process.platform !== 'darwin') app.quit();
});
