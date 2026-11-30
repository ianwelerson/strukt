import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AppCommand, BridgeEvent, IpcStats, StruktBridge, TerminalStreamChunk } from '@strukt/shared';

/**
 * Electron wraps errors from the main process as "Error invoking remote method 'x': TRPCClientError:
 * …". Screens show the message itself, so the wrapping goes here, once.
 */
const plainError = (message: string) =>
  message.replace(/^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )*/, '');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const invoke = (channel: string, ...args: unknown[]): Promise<any> =>
  ipcRenderer.invoke(channel, ...args).catch((e: unknown) => {
    throw new Error(plainError(e instanceof Error ? e.message : String(e)));
  });

/**
 * Round trips of the window's engine calls, per procedure, while local diagnostics record
 * (ADR 0033). Off until the window asks for them; at most 128 timings kept per procedure.
 */
let ipcTiming: Map<string, { count: number; errors: number; max: number; values: number[] }> | null = null;
function timed<T>(path: unknown, call: Promise<T>): Promise<T> {
  const rows = ipcTiming;
  if (!rows || typeof path !== 'string') return call;
  const started = performance.now();
  const done = (ok: boolean) => {
    const ms = performance.now() - started;
    const row = rows.get(path) ?? { count: 0, errors: 0, max: 0, values: [] };
    row.count++;
    if (!ok) row.errors++;
    row.max = Math.max(row.max, ms);
    if (row.values.length < 128) row.values.push(ms);
    rows.set(path, row);
  };
  call.then(
    () => done(true),
    () => done(false),
  );
  return call;
}
const at = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] ?? 0;
const r1 = (n: number) => Math.round(n * 10) / 10;

/** The only surface the renderer sees. Channels are fixed; nothing else from Electron leaks through. */
const bridge: StruktBridge = {
  platform: process.platform,
  versions: { electron: process.versions.electron, chrome: process.versions.chrome },
  onCommand(handler) {
    const listener = (_e: IpcRendererEvent, command: AppCommand) => handler(command);
    ipcRenderer.on('strukt:command', listener);
    return () => ipcRenderer.removeListener('strukt:command', listener);
  },
  onNavigate(handler) {
    const listener = (_e: IpcRendererEvent, route: unknown) => {
      if (typeof route === 'string') handler(route);
    };
    ipcRenderer.on('strukt:navigate', listener);
    return () => ipcRenderer.removeListener('strukt:navigate', listener);
  },
  launchRoute() {
    return invoke('strukt:launch-route');
  },
  onEngineEvent(handler) {
    const listener = (_e: IpcRendererEvent, event: BridgeEvent) => handler(event);
    ipcRenderer.on('strukt:event', listener);
    return () => ipcRenderer.removeListener('strukt:event', listener);
  },
  attachTerminal(spaceId, id, from, handler) {
    const key = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const listener = (_e: IpcRendererEvent, k: unknown, chunk: TerminalStreamChunk) => {
      if (k === key) handler(chunk);
    };
    ipcRenderer.on('strukt:terminal-data', listener);
    ipcRenderer.send(
      'strukt:terminal-attach',
      key,
      String(spaceId),
      String(id),
      Math.max(0, Math.floor(Number(from) || 0)),
    );
    return () => {
      ipcRenderer.removeListener('strukt:terminal-data', listener);
      ipcRenderer.send('strukt:terminal-detach', key);
    };
  },
  setBadge(count) {
    ipcRenderer.send('strukt:badge', Math.max(0, Math.floor(Number(count) || 0)));
  },
  engineStatus() {
    return invoke('strukt:engine-status');
  },
  onEngineStatus(handler) {
    const listener = (_e: IpcRendererEvent, status: unknown) => {
      if (status === 'connecting' || status === 'connected' || status === 'offline') handler(status);
    };
    ipcRenderer.on('strukt:engine-status', listener);
    return () => ipcRenderer.removeListener('strukt:engine-status', listener);
  },
  engineProblem() {
    return invoke('strukt:engine-problem');
  },
  retryEngine() {
    return invoke('strukt:engine-retry');
  },
  query(path, input) {
    return timed(path, invoke('strukt:query', path, input));
  },
  write(path, input) {
    return timed(path, invoke('strukt:write', path, input));
  },
  ipcStats(keep) {
    const rows = ipcTiming;
    ipcTiming = keep === true ? new Map() : null;
    if (!rows) return [];
    return [...rows.entries()].slice(0, 300).map(([path, r]): IpcStats => {
      const sorted = [...r.values].sort((a, b) => a - b);
      return {
        path,
        count: r.count,
        errors: r.errors,
        p50: r1(at(sorted, 0.5)),
        p95: r1(at(sorted, 0.95)),
        max: r1(r.max),
      };
    });
  },
  appMetrics() {
    return invoke('strukt:app-metrics');
  },
  chooseRepo() {
    return invoke('strukt:choose-repo');
  },
  openEditor(spaceId) {
    return invoke('strukt:editor-open', String(spaceId));
  },
  chooseProjectLogo(projectId, reset) {
    return invoke('strukt:choose-project-logo', String(projectId), reset === true);
  },
  useSuggestedFolder() {
    return invoke('strukt:use-suggested-folder');
  },
  chooseCodeFolder() {
    return invoke('strukt:choose-code-folder');
  },
  codeRepos() {
    return invoke('strukt:code-repos');
  },
  addProjectFolder() {
    return invoke('strukt:add-project-folder');
  },
  chooseTargetFolder() {
    return invoke('strukt:choose-target-folder');
  },
  inspectRepo(path) {
    return invoke('strukt:inspect-repo', String(path));
  },
  permissions() {
    return invoke('strukt:permissions');
  },
  openPrivacySettings(pane) {
    return invoke(
      'strukt:open-privacy',
      pane === 'notifications' ? 'notifications' : pane === 'calendars' ? 'calendars' : 'screen',
    );
  },
  macCalendars(action) {
    return invoke(
      'strukt:mac-calendars',
      action === 'request' ? 'request' : action === 'sync' ? 'sync' : 'status',
    );
  },
  openTerminal(what) {
    return invoke(
      'strukt:open-terminal',
      ['gh-install', 'claude-login', 'claude-setup-token', 'uv-install', 'node-install'].includes(
        String(what),
      )
        ? what
        : 'gh-auth-login',
    );
  },
  openJobTerminal(jobId) {
    return invoke('strukt:open-job-terminal', String(jobId));
  },
  cliLink() {
    return invoke('strukt:cli-link');
  },
  setCliLink(on, confirmed) {
    return invoke('strukt:cli-link-set', on === true, confirmed === true);
  },
  restartEngine(confirmed) {
    return invoke('strukt:engine-restart', confirmed === true);
  },
  updates() {
    return invoke('strukt:updates');
  },
  checkForUpdates() {
    return invoke('strukt:updates-check');
  },
  installUpdate(confirmed) {
    return invoke('strukt:updates-install', confirmed === true);
  },
  downloadUpdate() {
    return invoke('strukt:updates-download');
  },
  whatsNew() {
    return invoke('strukt:whats-new');
  },
  // Set by the main process for a dev preview build, read once at load.
  preview: process.argv.includes('--strukt-preview'),
};

contextBridge.exposeInMainWorld('strukt', bridge);
