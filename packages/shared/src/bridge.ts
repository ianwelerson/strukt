import type { IpcStats } from './diagnostics';
import type { ShortcutId } from './shortcuts';

/** Commands the main process sends to the renderer (from the menu bar, Dock or menu-bar item). */
export type AppCommand = ShortcutId;

/** Daemon procedures the renderer may read through the bridge. Writes get their own calls. */
export const BRIDGE_QUERIES = [
  'health',
  'projects.list',
  'projects.icon',
  'projects.iconCandidates',
  'projects.removeCheck',
  'repoConfig.status',
  'repoConfig.diff',
  'repoConfig.file',
  'configSpace.status',
  'projects.overview',
  'projects.branches',
  'projects.prBranch',
  // Add a project from any repo, Create a new project
  'projects.hostRepos',
  'projects.findRepo',
  'projects.job',
  'projects.starters',
  'projects.starterCommand',
  'projects.repoOwners',
  'environments.list',
  'environments.suggest',
  'environments.gone',
  'spaces.list',
  'spaces.welcomeBack',
  'queue.list',
  'settings.get',
  'search.query',
  'ai.models',
  'ai.routes',
  'ai.providers',
  'generators.list',
  'generators.models',
  'ai.timeline',
  'ai.usage',
  'ai.changes',
  'ai.diff',
  'ai.hunks',
  'ai.turnFiles',
  'ai.turnFile',
  'ai.commands',
  'askTabs.list',
  'chapters.list',
  'chapters.asks',
  'chapters.search',
  'editor.status',
  'editor.importPreview',
  // One theme for the app and every editor (ADR 0036): the theme, and themes on Open VSX.
  'editor.theme',
  'editor.searchThemes',
  'run.status',
  // A space's terminals in its dock (ADR 0064).
  'terminals.list',
  'spaces.hooks',
  'spaces.timeline',
  'spaces.sealedChanges',
  'spaces.hooksProblems',
  // The ports and local URLs a space listens on (D34.1).
  'spaces.listening',
  'inbox.list',
  'inbox.needsYou',
  'inbox.alwaysAllowed',
  'work.board',
  'work.item',
  'work.statuses',
  'work.assignees',
  // Create ticket: connected trackers that can create, with teams and labels.
  'tickets.trackers',
  'queue.next',
  // Scheduled and triggered briefs (D34.3).
  'triggers.list',
  'integrations.list',
  'integrations.signInLink',
  'integrations.experimental',
  'mcp.list',
  'mcp.preview',
  'mcp.tools',
  'mcp.profile',
  'mcp.discover',
  'mcp.icon',
  'mcp.siteIcon',
  'mcp.search',
  'mcp.recommendations',
  'mcp.officialLookups',
  'mcp.forProject',
  'mcp.projectRecommendations',
  'mcp.suggestions',
  'mcp.resources',
  'mcp.signInLink',
  'mcp.config',
  'mcp.envLookup',
  'skills.find',
  'skills.preview',
  'skills.installed',
  'skills.updates',
  'skills.suggestions',
  'governor.status',
  'governor.processes',
  'governor.timeline',
  'workflows.list',
  'workflows.removed',
  'workflows.state',
  'checks.list',
  'reviews.list',
  'reviews.plan',
  'prs.view',
  'prs.history',
  'prs.draft',
  'verify.state',
  'verify.image',
  'verify.browser',
  'references.list',
  'activity.flow',
  'activity.calls',
  'activity.usage',
  'activity.time',
  'activity.timeRange',
  'activity.disk',
  'activity.logs',
  // Settings › Advanced › Diagnostics: whether it records, and Export.
  'diagnostics.status',
  'diagnostics.export',
  'activity.runs',
  'travel.status',
  'travel.lastPrepare',
  'outbox.list',
  'limits.list',
  'budgets.status',
  'codeReview.list',
  'codeReview.get',
  'codeReview.reports',
  'codeReview.files',
  'codeReview.fileDiff',
  'codeReview.threads',
  'codeReview.messages',
  'home.timeline',
  'home.models',
  'home.overview',
  'home.memory',
  'home.needsYou',
  'projectChat.timeline',
  'dashboardChat.timeline',
  'dashboardChat.models',
  'projectChat.models',
  // Setup and Settings (D17)
  'setup.state',
  'setup.requirements',
  'setup.claudeCli',
  'setup.claudeConnection',
  'claudeAccounts.list',
  'settings.explain',
  'settings.export',
  'settings.importPreview',
  'mcp.importScan',
  'workflows.get',
  'workflows.validate',
  'editor.layers',
  'editor.userData',
  // Auto, On or Off for a project, its languages and the suggestion to turn the editor off.
  'editor.fit',
  // Dashboards (D18.5): cached results only; reading them calls nothing.
  'dashboards.list',
  'dashboards.get',
  'dashboards.unmarkedCall',
  // Dashboards by hand (D18.8)
  'dashboards.files.list',
  // Sharing dashboards (ADR 0033): changes waiting in spaces, and Home's shared repo.
  'dashboards.changes.list',
  'dashboards.repo.status',
  // Strukt as an MCP server (D34.4): who called it lately, for its card in Connections.
  'outside.callers',
  // Today (ADR 0078): the day, its plan, calendars, meetings, the standup, focus, people, End the day.
  'today.view',
  'today.brief',
  'today.items',
  'today.plan',
  'calendar.list',
  'calendar.events',
  'meetings.context',
  'meetings.draft',
  'standup.draft',
  'focus.status',
  'people.list',
  'day.sheet',
] as const;
export type BridgeQuery = (typeof BRIDGE_QUERIES)[number];

/**
 * Daemon procedures the renderer may change things with. Each one is checked in the main
 * process (name and input shape) before it reaches the daemon, which checks again.
 */
export const BRIDGE_WRITES = [
  'ai.send',
  'ai.editMessage',
  'ai.revertAttempt',
  'ai.undoRevertAttempt',
  'ai.sendNow',
  'ai.cancelWaiting',
  'ai.stop',
  'ai.setModel',
  'ai.setProvider',
  'ai.compact',
  'ai.keepHunk',
  'ai.revertHunk',
  'ai.attach',
  'ai.takeOver',
  'ai.handBack',
  'askTabs.open',
  'askTabs.ask',
  'askTabs.close',
  'spaces.message',
  'spaces.setMode',
  'spaces.setPriority',
  'spaces.setAutonomy',
  'chapters.draftHandover',
  'chapters.start',
  'chapters.ask',
  'chapters.rename',
  'editor.touch',
  'editor.warm',
  'editor.import',
  'editor.setTheme',
  'editor.installTheme',
  'editor.dismissThemeOffer',
  'editor.saveUserData',
  'editor.saveSnippet',
  'editor.stopTerminals',
  'editor.reportContext',
  // The terminal dock (ADR 0064): open, type, resize and close a space's terminals.
  'terminals.open',
  'terminals.write',
  'terminals.resize',
  'terminals.close',
  'run.start',
  'run.stop',
  'run.restart',
  'projects.add',
  'projects.update',
  'projects.useRepoIcon',
  'projects.remove',
  'projects.clone',
  'projects.stopJob',
  'projects.createFromStarter',
  'projects.adoptFolder',
  'projects.publish',
  'projects.proposeRepoSettings',
  'projects.applyRepoChange',
  'repoConfig.seen',
  'repoConfig.commit',
  'repoConfig.openForCommit',
  'configSpace.add',
  'configSpace.use',
  'environments.add',
  'environments.update',
  'environments.remove',
  'environments.keep',
  'spaces.create',
  'spaces.retry',
  'spaces.openReviewed',
  'spaces.fixHooks',
  // Your push, after a confirm (the Push dialog of a project with no checks).
  'spaces.push',
  'spaces.spinOff',
  'spaces.rename',
  'spaces.linkTicket',
  'spaces.archive',
  'spaces.restore',
  'spaces.answerWelcomeBack',
  'inbox.answer',
  'inbox.dismiss',
  'inbox.forgetAlwaysAllowed',
  'queue.addBrief',
  'queue.attach',
  'queue.detach',
  'queue.addItem',
  'queue.update',
  'queue.move',
  'queue.saveForLater',
  'queue.queueAgain',
  'queue.remove',
  'queue.startNow',
  'triggers.add',
  'triggers.update',
  'triggers.remove',
  'triggers.runNow',
  'work.refresh',
  'work.moveStatus',
  'work.setPriority',
  'work.setTitle',
  'work.setAssignee',
  'tickets.create',
  'work.setProject',
  'work.start',
  'work.startIteration',
  'integrations.connect',
  'integrations.disconnect',
  'generators.configure',
  'integrations.setExperimental',
  'integrations.addAcpAgent',
  'integrations.removeAcpAgent',
  'integrations.checkAcpAgent',
  'integrations.acpSignIn',
  'mcp.add',
  'mcp.remove',
  'mcp.setEnabled',
  'mcp.setSecret',
  'mcp.addSecret',
  'mcp.check',
  'mcp.propose',
  'mcp.confirmMapping',
  'mcp.autoMap',
  'mcp.setCategory',
  'mcp.dismiss',
  // A docs lookup spends a small AI call: the window asks first and sends confirmed.
  'mcp.lookupOfficial',
  'mcp.confirmFromRepo',
  'mcp.setForProject',
  'mcp.signIn',
  'mcp.finishSignIn',
  'mcp.cancelSignIn',
  'mcp.update',
  'mcp.useEnvSecret',
  'dashboards.files.save',
  'dashboards.files.remove',
  'dashboards.files.copy',
  // Sharing dashboards (ADR 0033): each after the window's confirm card.
  'dashboards.changes.save',
  'dashboards.changes.commit',
  'dashboards.repo.connect',
  'dashboards.repo.disconnect',
  'dashboards.repo.fetch',
  'dashboards.repo.share',
  'dashboards.repo.resolve',
  'skills.install',
  'skills.remove',
  'skills.update',
  'skills.hideSuggestion',
  'features.set',
  'governor.setSlots',
  'governor.setPacing',
  'workflows.setForSpace',
  'workflows.check',
  'workflows.advance',
  'workflows.approve',
  'checks.run',
  'checks.stop',
  'reviews.run',
  'reviews.dismiss',
  'reviews.send',
  'prs.open',
  'prs.update',
  'prs.squash',
  'prs.refresh',
  'prs.updateBranch',
  'prs.retarget',
  'prs.rerequestReview',
  'prs.markReady',
  'prs.newIteration',
  'prs.sendIssue',
  'verify.run',
  'verify.stop',
  'verify.confirm',
  'verify.installBrowser',
  'verify.uploadEvidence',
  'references.add',
  'references.update',
  'references.remove',
  'references.fetch',
  'settings.setPr',
  'presence.beat',
  'activity.measureDisk',
  // The window's numbers while diagnostics record (no text, only counts and timings).
  'diagnostics.report',
  'travel.check',
  'travel.setLowBandwidth',
  'travel.dismissSuggestion',
  'travel.prepare',
  'travel.catchUp',
  'travel.setSetting',
  'outbox.send',
  'outbox.discard',
  'limits.carryOn',
  'codeReview.sync',
  'codeReview.addByLink',
  'codeReview.hide',
  'codeReview.unhide',
  'codeReview.checkout',
  'codeReview.removeCheckout',
  'codeReview.review',
  'codeReview.preReview',
  'codeReview.markViewed',
  'codeReview.saveDraft',
  'codeReview.addComment',
  'codeReview.updateComment',
  'codeReview.removeComment',
  'codeReview.ask',
  'codeReview.allowTests',
  'codeReview.post',
  'codeReview.attachImage',
  'settings.setReview',
  'home.send',
  'home.stop',
  'home.confirm',
  'home.decline',
  'home.draftHandover',
  'home.newChapter',
  'home.setModel',
  'home.setProvider',
  'home.remember',
  'home.editMemory',
  'home.forget',
  'home.brief',
  // The project chat (D18.4)
  'projectChat.send',
  'dashboardChat.start',
  'dashboardChat.send',
  'dashboardChat.stop',
  'dashboardChat.clear',
  'dashboardChat.confirm',
  'dashboardChat.decline',
  'dashboardChat.setModel',
  'dashboardChat.setProvider',
  'projectChat.explore',
  'projectChat.dashboard',
  'home.dashboard',
  'projectChat.stop',
  'projectChat.confirm',
  'projectChat.decline',
  'projectChat.newChapter',
  'projectChat.setModel',
  'projectChat.setProvider',
  'settings.setHome',
  // Setup and Settings (D17)
  'setup.saveAiKey',
  'setup.finish',
  'setup.useClaudeCli',
  'setup.connectClaude',
  'setup.claudeConnectCode',
  'setup.saveClaudeToken',
  'setup.cancelConnectClaude',
  'claudeAccounts.add',
  'claudeAccounts.saveKey',
  'claudeAccounts.remove',
  'setup.disconnectClaude',
  // Stops looking in a folder; adding one goes through the folder dialog (addProjectFolder).
  'setup.removeProjectFolder',
  'settings.set',
  'settings.unset',
  'settings.promote',
  'settings.import',
  'settings.reset',
  'mcp.importFound',
  'workflows.save',
  'workflows.remove',
  'workflows.recreate',
  'engine.resume',
  'editor.setLayer',
  'editor.promote',
  'editor.dismissOffSuggestion',
  // Dashboards (D18.5): Refresh, and confirming a dashboard's read-only calls.
  'dashboards.refresh',
  'dashboards.approve',
  // Your own range or filter in a dashboard's header (decision 13).
  'dashboards.setView',
  // A source's exact call of a tool not marked read-only, after the card that says so.
  'dashboards.allowUnmarked',
  'dashboards.test',
  // Today (ADR 0078). Approve, Create, Reply and End the day follow their own confirm in the window.
  'today.approve',
  'today.change',
  'today.snooze',
  'today.dismiss',
  'today.pick',
  'calendar.add',
  'calendar.addMac',
  'calendar.remove',
  'calendar.sync',
  'meetings.link',
  'meetings.notes',
  'meetings.createTicket',
  'focus.start',
  'focus.stop',
  'people.sync',
  'people.markRead',
  'people.reply',
  'day.end',
] as const;
export type BridgeWrite = (typeof BRIDGE_WRITES)[number];

/** A terminal's output from `offset`, its end, or why the stream stopped (the engine went away). */
export type TerminalStreamChunk =
  { offset: number; data: string } | { exit: number | null } | { error: string };

/**
 * Engine events the main process forwards to windows as they happen: the governor's level,
 * freezes and editor sleep. Windows can't subscribe to anything else.
 */
export const BRIDGE_EVENTS = [
  'governor.level_changed',
  'governor.editors',
  'governor.froze',
  'governor.resumed',
  'governor.killed',
  'governor.started',
  'governor.made_room',
  // Travel mode (D16): the connection, your switch, the Outbox and usage limits.
  'travel.offline',
  'travel.online',
  'travel.low_bandwidth',
  'outbox.held',
  'outbox.sent',
  'usage.limit_reached',
  'usage.limit_cleared',
  // A notification for you; the main process shows it as a macOS notification.
  'notification.sent',
  // Spaces and Inbox cards changing: the window re-reads instead of polling every few seconds.
  'space.created',
  'space.status_changed',
  'space.setup_step',
  'space.ready',
  'space.renamed',
  'space.archived',
  'space.restored',
  // Its status line changed (D34.2): the sidebar and the switcher show it.
  'space.status_line_changed',
  'inbox.added',
  'inbox.answered',
  'inbox.dismissed',
  // Local diagnostics turned on or off: the window starts or stops its report.
  'diagnostics.started',
  'diagnostics.stopped',
  // The config space (ADR 0044): its .strukt/ changed, or changes were added. Screens that read
  // .strukt/ re-read.
  'repo_config.changed',
  'config_space.started',
  'config_space.added',
  'config_space.recognized',
  // Today (ADR 0078): the window re-reads the day when these happen.
  'today.brief_ready',
  'today.plan_approved',
  'today.plan_stale',
  'today.start_held',
  'today.end_day_offered',
  'calendar.synced',
  'calendar.sync_failed',
  'focus.started',
  'focus.ended',
  'people.synced',
  // The theme changed somewhere else (the CLI, the terminal dashboard, Home): windows apply it.
  'editor.theme_changed',
  // A space's PR, checks and reviews: its header and panels re-read on these, not every 3 s.
  'pr.opened',
  'pr.updated',
  'pr.status_changed',
  'pr.marked_ready',
  'pr.retargeted',
  'ci.run_started',
  'ci.run_finished',
  'review.started',
  'review.finished',
  'review.findings_sent',
  'review.finding_dismissed',
  'checks.started',
  'checks.finished',
  'workflow.phase_entered',
  'workflow.finished',
  'workflow.plan_approved',
  'workflow.requirement_approved',
  'space.iteration_started',
] as const;
export type BridgeEventType = (typeof BRIDGE_EVENTS)[number];

/** One forwarded engine event. */
export interface BridgeEvent {
  seq: number;
  at: number;
  type: BridgeEventType;
  subjectId: string | null;
  data: Record<string, unknown>;
}

export type EngineStatus = 'connecting' | 'connected' | 'offline';

/** What an editor frame needs to reach the editor server. Posted to the frame's origin only. */
export interface EditorFrameConfig {
  spaceId: string;
  /** `127.0.0.1:<port>` */
  remoteAuthority: string;
  connectionToken: string;
  /** The space's folder. */
  folder: string;
  commit?: string;
  /** Your editor settings, keybindings and snippets: the same for every space. */
  userData?: { settings: string; keybindings: string; snippets: Record<string, string> };
  /** What the space's terminals get in their environment: its port and its markers. */
  terminalEnv?: Record<string, string>;
}

/** A space's editor, ready to load. */
export interface OpenedEditor {
  /** The frame's URL: `strukt-editor://<space>/index.html#spaceId=…`, with nothing secret in it. */
  url: string;
  /** Sent to the frame when it asks (`strukt-editor-hello`), never put in the URL. */
  config: EditorFrameConfig;
  /** The editor server's start count; when `editor.status` reports another, frames reconnect. */
  generation: number;
  /**
   * The server's extension installs so far (`editor.status`'s `extensionsRevision`). When
   * background installs end at a higher count, this frame loads again to pick them up.
   */
  extensionsRevision?: number;
}

/** What the preload script exposes to the renderer as `window.strukt`. */
export interface StruktBridge {
  readonly platform: string;
  readonly versions: { readonly electron: string; readonly chrome: string };
  /** Runs `handler` for every command from the native menus. Returns an unsubscribe function. */
  onCommand(handler: (command: AppCommand) => void): () => void;
  /** Runs `handler` with a notification's route when you click it (`space/spc_1`, `activity`). */
  onNavigate(handler: (route: string) => void): () => void;
  /** The route Strukt was opened on from a notification, once; null for a normal start. */
  launchRoute(): Promise<string | null>;
  /** Shows a count on the Dock icon (0 clears it). */
  setBadge(count: number): void;
  /** Whether the app is connected to the background engine. */
  engineStatus(): Promise<EngineStatus>;
  /**
   * Runs `handler` on every change of the engine status (lost, finding it again, back). The app
   * finds a restarted engine by itself. Returns an unsubscribe function.
   */
  onEngineStatus?(handler: (status: EngineStatus) => void): () => void;
  /** Why the engine isn't reachable (null when it is) and where its log is. */
  engineProblem?(): Promise<{ error: string | null; log: string }>;
  /** Tries to reach the engine now, starting it when this app may. */
  retryEngine?(): Promise<EngineStatus>;
  /** Reads from the engine. Only the procedures in BRIDGE_QUERIES are allowed. */
  query<T = unknown>(path: BridgeQuery, input?: unknown): Promise<T>;
  /** Changes something in the engine. Only the procedures in BRIDGE_WRITES are allowed. */
  write<T = unknown>(path: BridgeWrite, input: unknown): Promise<T>;
  /**
   * Opens the folder picker and looks at the repo you chose (its projects, remote and default
   * branch). Resolves to null when you cancel. Only a repo chosen here can be added.
   */
  chooseRepo(): Promise<unknown>;
  /** Runs `handler` for each engine event in BRIDGE_EVENTS. Returns an unsubscribe function. */
  onEngineEvent(handler: (event: BridgeEvent) => void): () => void;
  /**
   * Streams one of a space's terminals (ADR 0064): its kept output from `from` on, then each new
   * chunk, then its end. Returns the stop. Missing in builds from before the terminal dock.
   */
  attachTerminal?(
    spaceId: string,
    id: string,
    from: number,
    handler: (chunk: TerminalStreamChunk) => void,
  ): () => void;
  /** Starts the editor server if needed and returns where the space's editor frame loads. */
  openEditor(spaceId: string): Promise<OpenedEditor>;
  /**
   * Opens the folder picker for your code folder and lists the git repos in it. Resolves to
   * null when you cancel. Repos found here can then be looked at with `inspectRepo`.
   */
  chooseCodeFolder(): Promise<{ folder: string; repos: { name: string; path: string }[] } | null>;
  /** Picks an image as a project's logo (copied into the repo's .strukt/icons/), or resets it. */
  chooseProjectLogo(projectId: string, reset?: boolean): Promise<unknown>;
  /** Uses setup's suggested code folder (the engine names it) without the folder dialog. */
  useSuggestedFolder(): Promise<{ folder: string; repos: { name: string; path: string }[] } | null>;
  /**
   * The repos in your project folders (the code folder setup saved and the others you added) and
   * next to your projects, each with its folder and the projects it already has, for Add a
   * project. Null when no folder is set. These can then be looked at with `inspectRepo`.
   */
  codeRepos(): Promise<{
    folder: string;
    folders: string[];
    repos: { name: string; path: string; folder: string; projects: number }[];
  } | null>;
  /**
   * Opens the folder picker and adds the folder to the ones Strukt looks for projects in, listing
   * its repos. Resolves to null when you cancel.
   */
  addProjectFolder(): Promise<{ folder: string; repos: { name: string; path: string }[] } | null>;
  /**
   * Opens the folder picker for where a clone or a new project goes. Resolves to the folder, or
   * null when you cancel. Only a folder chosen here (or one of your project folders) can be used.
   */
  chooseTargetFolder(): Promise<string | null>;
  /** Looks at a repo found in the code folder you chose, as `chooseRepo` does. */
  inspectRepo(path: string): Promise<unknown>;
  /** macOS permissions setup checks: Screen Recording for full-resolution evidence. */
  permissions(): Promise<{ screen: 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown' }>;
  /** Opens the Privacy pane in System Settings for one permission. */
  openPrivacySettings(pane: 'screen' | 'notifications' | 'calendars'): Promise<void>;
  /**
   * The calendars on this Mac (Today, D36.14): their permission, asking for it (your click on
   * Use calendars on this Mac), the calendars to pick from, and reading them now.
   */
  macCalendars(action: 'status' | 'request' | 'sync'): Promise<{
    authorization: 'authorized' | 'denied' | 'restricted' | 'not_determined' | 'write_only';
    calendars: { id: string; title: string; source?: string; color?: string }[];
    available: boolean;
  }>;
  /** Opens Terminal on a fixed command you finish there: signing in to or installing the GitHub CLI. */
  openTerminal(
    what:
      'gh-auth-login' | 'gh-install' | 'claude-login' | 'claude-setup-token' | 'uv-install' | 'node-install',
  ): Promise<void>;
  /**
   * Opens Terminal on a clone or starter that couldn't finish here, to finish it by hand. The
   * command comes from the engine's record of that job, never from the window.
   */
  openJobTerminal(jobId: string): Promise<void>;
  /** A development build running with a copy of your data, without the engine or agents (D17.5). */
  readonly preview: boolean;
  /** The `strukt` command's link at ~/.local/bin/strukt. */
  cliLink(): Promise<CliLinkStatus>;
  /** Links (on) or unlinks the `strukt` command. Only after you confirm in the window. */
  setCliLink(on: boolean, confirmed: true): Promise<CliLinkStatus>;
  /** Stops the engine and starts it again. Only after you confirm when work is running. */
  restartEngine(confirmed: true): Promise<EngineStatus>;
  /** Where updates stand: off with a reason in test builds, or the real state. */
  updates(): Promise<UpdateStatus>;
  /** Looks for an update now (it downloads by itself when there is one). */
  checkForUpdates(): Promise<UpdateStatus>;
  /**
   * Restarts into a downloaded update. With work running the app asks first, like quitting;
   * resolves false when you cancel. The engine restarts after the window, once it is idle.
   */
  installUpdate(confirmed: true): Promise<boolean>;
  /**
   * Opens the newer version's download in the browser, when this copy can't install it itself
   * (state `manual`). The address comes from the main process, never from the window.
   */
  downloadUpdate(): Promise<void>;
  /**
   * The running version's release notes. `show` is true once, on the first launch of a new
   * version (after an update or installing a newer build by hand); `notes` are the update's own
   * when this app downloaded it, or null to use the CHANGELOG bundled with the build.
   */
  whatsNew(): Promise<WhatsNew>;
  /**
   * Local diagnostics (ADR 0033): the round trips of `query` and `write` per procedure since the
   * last call, and starts over. Timing starts with the first call; `keep: false` stops it.
   */
  ipcStats?(keep: boolean): IpcStats[];
  /** The app's processes by Electron type: how many, their memory in bytes and CPU in percent. */
  appMetrics?(): Promise<{ type: string; count: number; bytes: number; cpu: number }[]>;
}

/** What's new in the running version (Settings › Advanced › Updates, and once after an update). */
export interface WhatsNew {
  version: string;
  notes: string | null;
  show: boolean;
}

/** Where the `strukt` command's link stands (Settings › Advanced, setup). */
export interface CliLinkStatus {
  /**
   * linked: points at this app. missing: nothing there. elsewhere: a link to another copy,
   * linking replaces it. blocked: a real file, left alone. unavailable: a development build.
   * translocated: macOS runs the app from a temporary copy until it is in Applications.
   */
  state: 'linked' | 'missing' | 'elsewhere' | 'blocked' | 'unavailable' | 'translocated';
  /** `~/.local/bin/strukt` */
  path: string;
  target: string | null;
  /** ~/.local/bin is on your terminal's PATH. */
  onPath: boolean;
}

/**
 * Why updates are off (D19.2). test-build: a build that can't update itself (not a Mac).
 * development: running from the sources. preview: a dev preview build. no-feed: built without
 * a releases feed. turned-off: STRUKT_UPDATES=off. translocated: macOS runs a temporary copy
 * until the app is in Applications (signed builds, ADR 0025 covers unsigned ones). demo: demo
 * mode (STRUKT_DEMO=1) reaches no real service.
 */
export type UpdateOffReason =
  'test-build' | 'development' | 'preview' | 'no-feed' | 'turned-off' | 'translocated' | 'demo';

/**
 * Why an unsigned test build can't install a newer version itself (ADR 0025), so it offers the
 * download instead. disk-image: it runs from the mounted disk image. translocated: macOS runs a
 * temporary copy. read-only: its folder can't be written. no-checksum: the feed gave no SHA-256
 * for the ZIP. check-failed: the download or one of its checks failed. install-failed: the swap
 * didn't finish and the running version stays.
 */
export type ManualUpdateReason =
  'disk-image' | 'translocated' | 'read-only' | 'no-checksum' | 'check-failed' | 'install-failed';

/** Where updates stand (Settings › Advanced). `current` is this app's version. */
export type UpdateStatus =
  | { state: 'off'; reason: UpdateOffReason; current: string }
  | {
      state: 'idle' | 'checking' | 'up-to-date' | 'downloading' | 'ready' | 'manual' | 'error';
      current: string;
      /** When the feed last answered. */
      checkedAt: number | null;
      /** The newer version: downloaded once ready, offered as a download when manual. */
      next?: string | null;
      error?: string;
      /** An unsigned test build that installs updates itself, checked by Strukt (ADR 0025). */
      unsigned?: boolean;
      /** Why this copy can't install `next` itself (state `manual`), in plain words. */
      manual?: { reason: ManualUpdateReason; detail?: string };
    };
