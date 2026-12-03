/**
 * The real engine stack for UI tests: core over an in-memory database, the router called
 * in-process, and the scripted FakeProvider as the AI. `window.strukt` routes the bridge's
 * reads and writes through it, so the UI is tested end to end without spending tokens.
 */
import { appRouter, createCallerFactory, listProcedures, routerCall, type ApiContext } from '@strukt/api';
import { fakeTerminals } from '@strukt/api/testing';
import { createHome, type HomeService } from '@strukt/home';
import {
  createCore,
  createDashboards,
  projectSpecSource,
  type ChecksRunner,
  type Core,
  type CoreOptions,
  type Exec,
  type McpCaller,
} from '@strukt/core';
import { createMcpHost, type ImportSourceFile } from '@strukt/provider-mcp';
import { openDatabase } from '@strukt/db';
import {
  memorySecretStore,
  ProviderRegistry,
  type CodeHostProvider,
  type PermitVerdict,
  type ToolCall,
} from '@strukt/providers';
import {
  createFakeProvider,
  createFakeSmallModel,
  type FakeProvider,
  type FakeProviderOptions,
  type FakeSmallModel,
} from '@strukt/providers/testing';
import {
  createGovernor,
  createSampleStore,
  DEFAULT_SLOTS,
  DEFAULT_THRESHOLDS,
  FakeProcesses,
  MB,
  SELF,
  type Governor,
} from '@strukt/governor';
import { clonefile } from '@strukt/native-darwin';
import {
  applyImport,
  createEditorLayers,
  createThemeService,
  createUserDataStore,
  previewImport,
  readVsCodeSetup,
  type UserDataStore,
  type VsCodePaths,
} from '@strukt/editor';
import type {
  BridgeEvent,
  CliLinkStatus,
  StruktBridge,
  UpdateStatus,
  WhatsNew,
} from '@strukt/shared/browser';
import { BRIDGE_EVENTS, diagnosticsRun, type WindowReport } from '@strukt/shared/browser';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface TestEngine {
  core: Core;
  /** The Keychain stand-in: keys saved from Settings land here. */
  secrets: ReturnType<typeof memorySecretStore>;
  /** The governor over a fake process table and fake memory readings. */
  governor: Governor;
  procs: FakeProcesses;
  /** Change it, then call `governor.sample(now)` to read it. */
  memory: { free: number; swap: number; pressure: number; total: number };
  fake: FakeProvider;
  small: FakeSmallModel;
  home: HomeService;
  folder: string;
  spaceId: string;
  projectId: string;
  /** The folder the next "Choose a folder…" returns, as if you picked it; null cancels. */
  pickRepo(folder: string | null): void;
  pickCodeFolder(folder: string | null): void;
  /** The folder the next Add folder… or Where's Choose a folder… returns; null cancels. */
  pickOtherFolder(folder: string | null): void;
  /** The strukt command's link as the main process would report it; change it to test states. */
  cliLink: CliLinkStatus;
  /** How many times Restart the engine was called. */
  restarts(): number;
  /** Updates as the main process reports them; change it to test states. */
  updates: { status: UpdateStatus; installs: number; downloads: number };
  /** What the main process says about What's new (show once, then false). */
  whatsNew: WhatsNew;
  /** The route the app was opened on from a notification (read once). */
  launch: { route: string | null };
  /** A notification clicked while the app is open. */
  clickNotification(route: string): void;
  /** Your editor settings, as the daemon keeps them. */
  userData: UserDataStore;
  /** Extension batches the import (or a theme install) asked the editor server to install. */
  installs: string[][];
  /** What the fake Open VSX was asked. */
  openVsxCalls: string[];
  /** Jobs opened in Terminal to finish by hand. */
  terminals: string[];
  /** Spaces whose terminals were stopped (ADR 0053); their marked processes are gone. */
  terminalStops: string[];
  /** The dock's terminals (ADR 0064), echoing what you type. */
  ptys: ReturnType<typeof fakeTerminals>;
  /** What the window reported to the diagnostics recorder. */
  diagnosticsReports: WindowReport[];
  close(): Promise<void>;
}

export function startTestEngine(
  options: {
    fake?: FakeProviderOptions;
    mode?: 'editor' | 'ai';
    small?: (prompt: string) => string;
    /** The policy guard's decision per tool call (the daemon uses @strukt/policy). */
    guard?: (call: ToolCall) => PermitVerdict;
    /** Folder for spaces; with it the engine can create spaces (APFS clone, no setup commands). */
    spacesRoot?: string;
    /** The project's repo (a git repo the test made); a fresh empty folder otherwise. */
    folder?: string;
    remoteUrl?: string;
    /** A code host for PRs (the fake one). */
    codeHost?: CodeHostProvider;
    checksRunner?: ChecksRunner;
    /** Where "VS Code" keeps its setup, for the import. Defaults to a folder with nothing in it. */
    vscode?: VsCodePaths;
    /** Extensions "on Open VSX"; the rest are not. */
    openVsx?: string[];
    /**
     * Theme extensions on a fake Open VSX, by id: their name and themes. Installing one puts it
     * in the editor's extensions folder, as the editor server would.
     */
    themeGallery?: Record<string, { name: string; themes: TestTheme[] }>;
    /** The connection check (Travel mode); without it the engine counts as online. */
    probe?: () => Promise<boolean>;
    /** Where Code Review puts PR checkouts; without it they can't be made. */
    reviewsRoot?: string;
    /** Other apps' MCP configs for setup's import; with it the engine has an MCP host. */
    mcpImportFiles?: ImportSourceFile[];
    /** Answers setup's requirement checks instead of running the commands. */
    setupExec?: Exec;
    /** MCP servers as the dashboards engine sees them; with it the engine has dashboards. */
    dashboardsMcp?: McpCaller;
    /** How clones and starters run (a fake runner, so nothing comes from npm). */
    sources?: CoreOptions['sources'];
    /** Experimental providers (text generators), each registered only while its switch is on. */
    experimental?: (
      core: () => Core,
      secrets: ReturnType<typeof memorySecretStore>,
    ) => NonNullable<CoreOptions['experimental']>;
    /** The price table for models other than Claude. */
    priceTable?: CoreOptions['priceTable'];
    /** Today (ADR 0078): calendars and the clock, fakes in tests. */
    today?: CoreOptions['today'];
  } = {},
): TestEngine {
  const database = openDatabase({ file: ':memory:' });
  const fake = createFakeProvider({ id: 'claude', displayName: 'Claude', ...options.fake });
  const small = createFakeSmallModel(options.small ? (r) => options.small!(r.prompt) : undefined);
  const registry = new ProviderRegistry()
    .register({ kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'none', tested: true }, fake)
    .register({ kind: 'small_model', id: small.id, displayName: 'Small', auth: 'none', tested: true }, small);
  if (options.codeHost)
    registry.register(
      { kind: 'code_host', id: options.codeHost.id, displayName: 'Fake host', auth: 'none', tested: true },
      options.codeHost,
    );
  const guard = options.guard;
  const secretStore = memorySecretStore();
  // The generators read their settings from the core once it exists.
  const core: Core = createCore(database, {
    providers: registry,
    secrets: secretStore,
    // Other Claude accounts (D22.3): fakes of their own once connected.
    claudeAccounts: {
      dir: mkdtempSync(join(tmpdir(), 'strukt-ui-accounts-')),
      sync: (accounts) => {
        const wanted = new Set(accounts.map((a) => `claude:${a.id}`));
        for (const m of registry.list('agent'))
          if (m.id.startsWith('claude:') && !wanted.has(m.id)) registry.unregister('agent', m.id);
        for (const a of accounts) {
          const id = `claude:${a.id}`;
          if (registry.find('agent', id)) continue;
          const displayName = `Claude (${a.name})`;
          registry.register(
            { kind: 'agent', id, displayName, auth: 'none', tested: false },
            createFakeProvider({ id, displayName }),
          );
        }
      },
    },
    ...(options.experimental ? { experimental: options.experimental(() => core, secretStore) } : {}),
    ...(options.priceTable ? { priceTable: options.priceTable } : {}),
    // Setup never runs this Mac's commands or asks Anthropic in tests.
    setup: {
      exec: options.setupExec ?? (async (file) => (file === 'git' ? 'git version 2.47.1' : '')),
      freeBytes: () => 200 * 1024 ** 3,
      checkAiKey: async (key) =>
        key.includes('bad')
          ? { ok: false, models: [], reason: 'Anthropic says this key is not valid.' }
          : { ok: true, models: ['claude-opus-5-5'] },
    },
    prRetryDelayMs: 0,
    ...(options.sources ? { sources: options.sources } : {}),
    ...(options.reviewsRoot
      ? { codeReview: { checkoutRoot: options.reviewsRoot, measure: async () => 180 * 1024 * 1024 } }
      : {}),
    ...(options.checksRunner ? { checksRunner: options.checksRunner } : {}),
    ...(options.probe ? { connectivityProbe: options.probe } : {}),
    ...(options.today ? { today: options.today } : {}),
    ai: { registry, runtime: { idleCloseMs: 0, ...(guard ? { sessionSetup: () => ({ guard }) } : {}) } },
    ...(options.spacesRoot
      ? { spaces: { root: options.spacesRoot, clone: clonefile, runCommand: async () => {} } }
      : {}),
  });
  const folder = options.folder ?? mkdtempSync(join(tmpdir(), 'strukt-ui-'));
  const project = core.projects.create({
    repoPath: folder,
    name: 'web',
    ...(options.remoteUrl ? { remoteUrl: options.remoteUrl } : {}),
  });
  if (options.mode)
    core.settings.set({
      key: 'spaces.defaultMode',
      value: options.mode,
      scope: { scope: 'project', id: project.id },
    });
  const space = core.spaces.create({
    projectId: project.id,
    title: 'Yearly price',
    branch: 'yearly-price',
    base: 'main',
    worktreePath: folder,
  });
  const userData = createUserDataStore(mkdtempSync(join(tmpdir(), 'strukt-ui-editor-')));
  const installs: string[][] = [];
  const openVsxCalls: string[] = [];
  const extensionsDir = join(userData.dir, '..', 'extensions');
  const gallery = options.themeGallery ?? {};
  const terminals: string[] = [];
  const vscode = options.vscode ?? {
    userDir: join(folder, 'no-vscode'),
    extensionsDir: join(folder, 'no-vscode'),
  };
  const lookup = async (id: string) =>
    options.openVsx?.includes(id)
      ? { found: true as const, version: '1.0.0', name: id }
      : { found: false as const };
  const procs = new FakeProcesses();
  procs.add({ pid: SELF, ppid: 1, name: 'node', footprint: 310 * MB });
  const memory = { free: 0.52, swap: 0.12, pressure: 1, total: 32 * 1024 * MB };
  const eventListeners = new Set<(e: BridgeEvent) => void>();
  // The engine's events reach the window as the app forwards them: every type in BRIDGE_EVENTS.
  // The governor's are sent by its own emit below.
  core.events.subscribe((e) => {
    if (e.type.startsWith('governor.') || !(BRIDGE_EVENTS as readonly string[]).includes(e.type)) return;
    for (const l of eventListeners)
      l({
        seq: e.seq,
        at: e.at,
        type: e.type as BridgeEvent['type'],
        subjectId: e.subjectId ?? null,
        data: (e.data ?? {}) as Record<string, unknown>,
      });
  });
  const store = createSampleStore(database);
  const governor = createGovernor({
    memory: () => ({ ...memory }),
    processes: procs,
    selfPid: SELF,
    signal: (pid, s) => procs.signal(pid, s),
    store,
    emit: (e) => {
      const row = core.events.append({ type: e.type, subjectId: e.subjectId, data: e.data });
      for (const l of eventListeners)
        l({
          seq: row.seq,
          at: row.at,
          type: e.type as BridgeEvent['type'],
          subjectId: e.subjectId ?? null,
          data: e.data,
        });
    },
    settings: () => {
      const s = core.settings.get();
      return {
        thresholds: DEFAULT_THRESHOLDS,
        slots: {
          ...DEFAULT_SLOTS,
          mode: s['queue.slots.mode'],
          ceiling: s['queue.slots.ceiling'],
          fixed: s['queue.slots.fixed'],
        },
        queuePaused: s['queue.paused'],
        keepAwake: false,
        pacing: s['memory.pacing'],
        terminalWarn: {
          on: s['memory.terminalWarn'],
          share: s['memory.terminalPercent'] / 100,
          tightShare: s['memory.terminalTightPercent'] / 100,
        },
      };
    },
    spaces: () => core.spaces.list({ includeArchived: true }),
    turns: () => core.ai.runtime.runningTurns(),
    interrupt: () => {},
    slotWaiters: () => core.ai.runtime.slotWaiters(),
  });
  governor.sample(Date.now());
  const terminalStops: string[] = [];
  const ptys = fakeTerminals();
  // The diagnostics recorder as the window sees it: it follows the setting and keeps reports.
  const diagnosticsReports: WindowReport[] = [];
  const diagnosticsStatus = () => {
    const s = core.settings.get();
    const on = s['diagnostics.record'];
    return {
      recording: on,
      since: on ? Date.now() - 3_600_000 : null,
      intervalMs: s['diagnostics.intervalSeconds'] * 1000,
      paused: null,
      folder: '/data/diagnostics',
      size: { bytes: on ? 3 * 1024 * 1024 : 0, files: on ? 2 : 0, oldestAt: null, newestAt: null },
      samples: on ? 60 : 0,
      caps: { maxBytes: s['diagnostics.maxMb'] * 1024 * 1024, keepDays: s['diagnostics.keepDays'] },
      overhead: { sampleMs: 2.5, cpuMs: 1.1, cpuShare: 0.002, bytesPerHour: 180_000 },
      findings: { file: '/data/diagnostics/findings.md', updatedAt: null },
      run: diagnosticsRun('/data/diagnostics'),
    };
  };
  const ctx: ApiContext = {
    diagnostics: {
      status: diagnosticsStatus,
      setRecording: (on) => {
        core.settings.set({ key: 'diagnostics.record', value: on });
        return diagnosticsStatus();
      },
      summary: () => ({ summary: {}, markdown: '# Strukt diagnostics\n' }),
      export: (from, to) => ({ from, to, summary: {}, markdown: '# Strukt diagnostics\n', samples: [] }),
      report: (r) => {
        const on = core.settings.get()['diagnostics.record'];
        if (on) diagnosticsReports.push(r);
        return { recording: on };
      },
      noteCall: () => {},
    },
    governor: {
      status: () => governor.status(Date.now()),
      usage: () => governor.usage(),
      timeline: (windowMs) => ({
        points: store.timeline(Date.now(), windowMs),
        events: core.events
          .list({ limit: 500 })
          .filter((e) => e.type.startsWith('governor.') || e.type.startsWith('space.'))
          .map((e) => ({ seq: e.seq, at: e.at, type: e.type, subjectId: e.subjectId, data: e.data })),
      }),
      manualStart: (spaceId) => governor.manualStart(Date.now(), spaceId),
    },
    core,
    log: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} } as never,
    daemon: {
      pid: 1,
      version: 'test',
      startedAt: Date.now(),
      lastTickAgeMs: () => 0,
      requestStop: () => {},
      markUserActive: () => {},
      connections: () => 1,
      noteCall: () => {},
    },
    // Stopping a space's terminals ends its marked terminal processes in the fake table.
    // The dock's terminals echo what you type (ADR 0064); see fakeTerminals.
    terminals: {
      ...ptys,
      stop: async (spaceId, folder) => {
        terminalStops.push(spaceId);
        const gone = [...procs.procs.values()].filter(
          (p) => p.env.STRUKT_SPACE_ID === spaceId && p.env.STRUKT_PROCESS === 'terminal',
        );
        for (const p of gone) procs.procs.delete(p.pid);
        const docked = ptys.list(spaceId).length;
        await ptys.stop(spaceId, folder);
        return gone.length + docked;
      },
    },
    // A run command that "runs" without a process: start records it, stop ends it.
    run: (() => {
      const runs = new Map<string, { command: string; port: number | null; state: 'running' | 'stopped' }>();
      const status = (spaceId: string) => {
        const r = runs.get(spaceId);
        return {
          state: r?.state ?? ('idle' as const),
          command: r?.command ?? null,
          port: r?.port ?? null,
          pid: null,
          exitCode: null,
          startedAt: r ? 1 : null,
          lines: r ? [{ seq: 1, text: `$ ${r.command}` }] : [],
          lastSeq: r ? 1 : 0,
        };
      };
      const start = (spaceId: string, input: { command: string; port: number | null }) => {
        runs.set(spaceId, { command: input.command, port: input.port, state: 'running' });
        return status(spaceId);
      };
      return {
        start,
        status,
        stop: async (spaceId: string) => {
          const r = runs.get(spaceId);
          if (r) r.state = 'stopped';
          return status(spaceId);
        },
        restart: async (spaceId: string, input: { command: string; port: number | null }) =>
          start(spaceId, input),
        stopAll: async () => {},
      };
    })(),
    // The editor server isn't part of these UI flows.
    editor: {
      start: async () => ({ remoteAuthority: '127.0.0.1:0', commit: 'test', generation: 1 }),
      stop: async () => {},
      touch: () => {},
      status: () => ({
        state: 'stopped',
        pid: null,
        port: null,
        restarts: 0,
        lastError: null,
        generation: 0,
        stoppedBecause: null,
        install: null,
      }),
      versions: { workbench: 'test', vscode: 'test', server: 'test', commit: 'test' },
      // Your editor settings and the import from VS Code are real; installs are recorded.
      userData: () => userData.forFrame(),
      saveUserData: (file, content) => userData.write(file, content),
      saveSnippet: (name, content) =>
        content === null ? userData.deleteSnippet(name) : userData.writeSnippet(name, content),
      layers: createEditorLayers(userData.dir.replace(/\/user$/, ''), userData),
      importPreview: () =>
        previewImport({
          setup: readVsCodeSetup(vscode),
          lookup,
          installed: installs.flat(),
          last: userData.lastImport(),
        }),
      themes: createThemeService({
        store: userData,
        extensionsDir,
        vscode,
        openVsxApi: 'https://open-vsx.test/api',
        fetch: fakeOpenVsx(gallery, openVsxCalls),
        install: async (ids) => {
          installs.push(ids);
          for (const id of ids) if (gallery[id]) addTestExtension(extensionsDir, id, gallery[id].themes);
          return { installed: ids.filter((id) => gallery[id]), failed: [] };
        },
      }),
      importFromVsCode: (choice) =>
        applyImport({
          setup: readVsCodeSetup(vscode),
          store: userData,
          choice,
          install: async (ids) => {
            installs.push(ids);
            return { installed: ids, failed: [] };
          },
          onOpenVsx: choice.extensions?.length ?? 0,
        }),
    },
  };
  if (options.mcpImportFiles)
    ctx.mcp = createMcpHost(database, {
      secrets: secretStore,
      connector: async () => {
        throw new Error('Tests run no MCP server.');
      },
      importFiles: options.mcpImportFiles,
    });
  if (options.dashboardsMcp)
    ctx.dashboards = createDashboards({
      database,
      specs: projectSpecSource({ files: core.dashboardFiles, projectIds: () => [project.id] }),
      mcp: options.dashboardsMcp,
    });
  // Home on the same router, with the fake agent and Strukt's tools.
  const home = createHome({
    database,
    core,
    procedures: () => listProcedures(),
    call: routerCall(ctx),
    cwd: folder,
    vitals: () => {
      const st = governor.status(Date.now());
      return {
        memory: { freePct: Math.round(st.memory.free * 100), level: st.memory.level },
        slots: { used: st.slots.used, capacity: st.slots.capacity, mode: st.slots.mode },
      };
    },
  });
  ctx.home = home;
  const caller = createCallerFactory(appRouter)(ctx);
  const call = (path: string, input: unknown) => {
    const fn = path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], caller) as (
      i: unknown,
    ) => Promise<unknown>;
    // The bridge sends JSON; so does this.
    return fn(input).then((r) => (r === undefined ? r : JSON.parse(JSON.stringify(r))));
  };
  let picked: string | null = null;
  let pickedFolder: string | null = null;
  let pickedOther: string | null = null;
  const cliLink: CliLinkStatus = {
    state: 'missing',
    path: '~/.local/bin/strukt',
    target: null,
    onPath: true,
  };
  let restarts = 0;
  // A test build, like CI's until signing is set up.
  const updates: { status: UpdateStatus; installs: number; downloads: number } = {
    status: { state: 'off', reason: 'test-build', current: '0.4.0' },
    installs: 0,
    downloads: 0,
  };
  const whatsNew: WhatsNew = { version: '0.4.0', notes: null, show: false };
  const launch: { route: string | null } = { route: null };
  const navigate = new Set<(route: string) => void>();
  const bridge: StruktBridge = {
    platform: 'darwin',
    versions: { electron: 'test', chrome: 'test' },
    onCommand: () => () => {},
    onNavigate: (handler) => {
      navigate.add(handler);
      return () => void navigate.delete(handler);
    },
    launchRoute: async () => {
      const r = launch.route;
      launch.route = null;
      return r;
    },
    onEngineEvent: (handler) => {
      eventListeners.add(handler);
      return () => eventListeners.delete(handler);
    },
    attachTerminal: (spaceId, id, from, handler) => {
      const found = ptys.get(id);
      if (!found || found.spaceId !== spaceId) {
        handler({ error: 'That terminal is no longer open.' });
        return () => {};
      }
      // Async like the real stream, and JSON like it.
      let stop: (() => void) | null = null;
      let stopped = false;
      queueMicrotask(() => {
        if (stopped) return;
        stop = ptys.attach(id, from, (chunk) => queueMicrotask(() => !stopped && handler({ ...chunk })));
      });
      return () => {
        stopped = true;
        stop?.();
      };
    },
    setBadge: () => {},
    engineStatus: async () => 'connected',
    query: call as StruktBridge['query'],
    write: call as StruktBridge['write'],
    chooseRepo: async () => (picked ? call('projects.inspect', { path: picked }) : null),
    chooseCodeFolder: async () =>
      (pickedFolder ? call('setup.findRepos', { folder: pickedFolder }) : null) as ReturnType<
        StruktBridge['chooseCodeFolder']
      >,
    codeRepos: async () => {
      const found = (await call('setup.codeRepos', {})) as Awaited<ReturnType<StruktBridge['codeRepos']>>;
      return found && (found.folders.length || found.repos.length) ? found : null;
    },
    addProjectFolder: async () =>
      (pickedOther ? call('setup.addProjectFolder', { folder: pickedOther }) : null) as ReturnType<
        StruktBridge['addProjectFolder']
      >,
    chooseTargetFolder: async () => pickedOther,
    inspectRepo: async (path) => call('projects.inspect', { path }),
    permissions: async () => ({ screen: 'granted' }),
    openPrivacySettings: async () => {},
    macCalendars: async () => ({ authorization: 'not_determined' as const, calendars: [], available: true }),
    openTerminal: async () => {},
    openJobTerminal: async (jobId: string) => void terminals.push(jobId),
    useSuggestedFolder: async () => null,
    // Choose image… opens a file dialog only in the app; going back to the detected icon works here.
    chooseProjectLogo: async (projectId, reset) =>
      reset ? call('projects.setLogo', { projectId, file: null }) : null,
    preview: false,
    // The strukt command's link, as the main process reports it.
    cliLink: async () => ({ ...cliLink }),
    setCliLink: async (on) => {
      cliLink.state = on ? 'linked' : 'missing';
      cliLink.target = on ? '/Applications/Strukt.app/Contents/Resources/runtime/bin/strukt' : null;
      return { ...cliLink };
    },
    restartEngine: async () => {
      restarts++;
      return 'connected';
    },
    updates: async () => ({ ...updates.status }),
    checkForUpdates: async () => {
      if (updates.status.state !== 'off')
        updates.status = { ...updates.status, state: 'up-to-date', checkedAt: Date.now() };
      return { ...updates.status };
    },
    installUpdate: async () => {
      updates.installs++;
      return true;
    },
    downloadUpdate: async () => {
      updates.downloads++;
    },
    whatsNew: async () => {
      const out = { ...whatsNew };
      whatsNew.show = false;
      return out;
    },
    // The editor frame isn't loaded in jsdom; a blank page stands in for it.
    openEditor: async (id) => ({
      url: 'about:blank',
      config: { spaceId: id, remoteAuthority: '127.0.0.1:1', connectionToken: 'x'.repeat(16), folder: '/x' },
      generation: 1,
    }),
  };
  (window as { strukt?: StruktBridge }).strukt = bridge;
  return {
    core,
    secrets: secretStore,
    governor,
    procs,
    memory,
    fake,
    small,
    home,
    folder,
    spaceId: space.id,
    projectId: project.id,
    userData,
    installs,
    openVsxCalls,
    terminals,
    terminalStops,
    ptys,
    diagnosticsReports,
    pickRepo(folder) {
      picked = folder;
    },
    cliLink,
    updates,
    whatsNew,
    launch,
    clickNotification: (route) => navigate.forEach((h) => h(route)),
    restarts: () => restarts,
    /** What the code folder picker answers in setup. */
    pickCodeFolder(folder: string | null) {
      pickedFolder = folder;
    },
    pickOtherFolder(folder: string | null) {
      pickedOther = folder;
    },
    async close() {
      delete (window as { strukt?: StruktBridge }).strukt;
      await home.shutdown();
      await core.shutdown();
      database.close();
      rmSync(folder, { recursive: true, force: true });
      rmSync(userData.dir, { recursive: true, force: true });
    },
  };
}

/** A theme in a fake extension: its label, dark or light, and its workbench colors. */
export interface TestTheme {
  label: string;
  uiTheme: 'vs' | 'vs-dark';
  colors: Record<string, string>;
}

/** Writes an extension folder and lists it in extensions.json, as the editor server does. */
export function addTestExtension(extensionsDir: string, id: string, themes: TestTheme[]): void {
  const folder = `${id}-1.0.0-universal`;
  const dir = join(extensionsDir, folder);
  mkdirSync(join(dir, 'themes'), { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      contributes: {
        themes: themes.map((t, i) => ({ label: t.label, uiTheme: t.uiTheme, path: `./themes/${i}.json` })),
      },
    }),
  );
  themes.forEach((t, i) =>
    writeFileSync(join(dir, 'themes', `${i}.json`), JSON.stringify({ colors: t.colors })),
  );
  let list: unknown[] = [];
  try {
    list = JSON.parse(readFileSync(join(extensionsDir, 'extensions.json'), 'utf8')) as unknown[];
  } catch {
    // The first one.
  }
  writeFileSync(
    join(extensionsDir, 'extensions.json'),
    JSON.stringify([...list, { identifier: { id }, version: '1.0.0', relativeLocation: folder }]),
  );
}

/** Open VSX's search and extension answers, from the gallery. */
function fakeOpenVsx(
  gallery: Record<string, { name: string; themes: TestTheme[] }>,
  calls: string[],
): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push(url.pathname + url.search);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/api/-/search') {
      const q = (url.searchParams.get('query') ?? '').toLowerCase();
      return json({
        extensions: Object.entries(gallery)
          .filter(([, e]) => !q || e.name.toLowerCase().includes(q))
          .map(([id, e]) => ({
            namespace: id.split('.')[0],
            name: id.split('.')[1],
            displayName: e.name,
            description: `${e.name} for the editor`,
            version: '1.0.0',
            downloadCount: 1200,
          })),
      });
    }
    const [, , publisher, name] = url.pathname.split('/');
    const entry = gallery[`${publisher}.${name}`];
    return entry ? json({ displayName: entry.name, categories: ['Themes'] }) : json({}, 404);
  }) as typeof fetch;
}
