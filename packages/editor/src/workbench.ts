/**
 * Workbench settings Strukt owns, shared by the daemon (which keeps your editor settings) and
 * the editor frame (which applies them). Browser-safe: no Node imports.
 */

/**
 * Strukt's layout around the workbench (D4.6, matching the mock): Strukt draws the activity
 * bar and the status bar, so VS Code's own are off, as are its title bar, menu, command
 * center, layout controls and accounts.
 */
export const LAYOUT_DEFAULTS = {
  'workbench.activityBar.location': 'hidden',
  // Flush parts and uppercase view headers, as in the mock (not the floating-panels look).
  'workbench.experimental.modernUI': false,
  'workbench.experimental.modernUIUppercaseViewHeaders': true,
  'workbench.statusBar.visible': false,
  'window.menuBarVisibility': 'hidden',
  'window.commandCenter': false,
  'workbench.layoutControl.enabled': false,
  'workbench.navigationControl.enabled': false,
  'window.customTitleBarVisibility': 'never',
  'workbench.editor.editorActionsLocation': 'default',
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'chat.commandCenter.enabled': false,
  'chat.disableAIFeatures': true,
  'workbench.tips.enabled': false,
  'workbench.welcomePage.walkthroughs.openOnInstall': false,
  'breadcrumbs.enabled': true,
  // The mock's explorer: Open editors first (collapsed), then the folder, Linked packages.
  'explorer.openEditors.visible': 9,
  // A space can have several terminals: their tabs show beside the panel once there are two.
  'terminal.integrated.tabs.enabled': true,
  'terminal.integrated.tabs.hideCondition': 'singleTerminal',
} as const;

/**
 * Source Control in a space shows one repository: the space's worktree. git would also open
 * repositories nested in it (scanned folders, files you open from them, submodules) and the
 * other worktrees of the same repository. Pushing goes through Strukt (its checks, then the
 * PR), so git's Publish and Sync buttons are off. Commit stays.
 */
export const SCM_DEFAULTS = {
  'git.autoRepositoryDetection': false,
  'git.detectWorktrees': false,
  'git.detectSubmodules': false,
  // A project can be one app of a monorepo, with its repository in a parent folder.
  'git.openRepositoryInParentFolders': 'always',
  'git.showActionButton': { commit: true, publish: false, sync: false },
  'git.postCommitCommand': 'none',
} as const;

/**
 * Settings you can't set from VS Code: Strukt's layout and Source Control, plus what would
 * reach the network or an account (telemetry, updates, Settings Sync, another gallery). An
 * import skips them and the frame never applies them from your settings.
 */
export const MANAGED_SETTINGS: readonly string[] = [
  ...Object.keys(LAYOUT_DEFAULTS),
  ...Object.keys(SCM_DEFAULTS),
  'telemetry.telemetryLevel',
  'telemetry.enableTelemetry',
  'telemetry.enableCrashReporter',
  'update.mode',
  'extensions.autoCheckUpdates',
  'extensions.gallery',
];

/** Prefixes of managed settings (`settingsSync.keybindingsPerPlatform`, …). */
export const MANAGED_PREFIXES: readonly string[] = ['settingsSync.', 'sync.', 'remote.SSH.'];

export const isManagedSetting = (key: string): boolean =>
  MANAGED_SETTINGS.includes(key) || MANAGED_PREFIXES.some((p) => key.startsWith(p));

/**
 * Settings only the app level holds (ADR 0036): one theme for the app and every space's editor.
 * A project or space never keeps its own; changing it in any editor changes it everywhere.
 */
export const APP_ONLY_SETTINGS: readonly string[] = ['workbench.colorTheme'];

export const isAppOnlySetting = (key: string): boolean => APP_ONLY_SETTINGS.includes(key);

/**
 * The look a new Strukt editor starts with when you have not chosen or imported one: One Dark
 * Pro Night Flat with vscode-icons' file icons (the mock's). Both come from Open VSX.
 */
export const DEFAULT_LOOK = {
  themeExtension: 'zhuangtongfa.material-theme',
  colorTheme: 'One Dark Pro Night Flat',
  iconExtension: 'vscode-icons-team.vscode-icons',
  iconTheme: 'vscode-icons',
} as const;

/** Your editor settings, keybindings and snippets: one set for every space. */
export interface UserData {
  /** `settings.json` (JSON with comments). */
  settings: string;
  /** `keybindings.json` (JSON with comments). */
  keybindings: string;
  /** User snippet files by name (`typescript.json`, `mine.code-snippets`). */
  snippets: Record<string, string>;
}

/** The two user files a frame can write back. */
export type UserFile = 'settings' | 'keybindings';

/**
 * Snippet file names Strukt keeps: a snippet extension and no path. Like VS Code's global
 * snippets files, a name may hold spaces, letters in any script and common punctuation.
 */
export const SNIPPET_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._()+@,'&-]{0,99}\.(json|code-snippets)$/u;

/** Upper bounds, so a broken file can't flood the frame or the daemon. */
export const USER_FILE_MAX = 1_000_000;
export const SNIPPET_FILES_MAX = 200;

/** Narrows untrusted data to `UserData`, or undefined. */
export function parseUserData(value: unknown): UserData | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const text = (x: unknown): x is string => typeof x === 'string' && x.length <= USER_FILE_MAX;
  if (!text(v.settings) || !text(v.keybindings)) return undefined;
  if (typeof v.snippets !== 'object' || v.snippets === null || Array.isArray(v.snippets)) return undefined;
  const entries = Object.entries(v.snippets as Record<string, unknown>);
  if (entries.length > SNIPPET_FILES_MAX) return undefined;
  const snippets: Record<string, string> = {};
  for (const [name, content] of entries) {
    if (!SNIPPET_NAME.test(name) || !text(content)) return undefined;
    snippets[name] = content;
  }
  return { settings: v.settings, keybindings: v.keybindings, snippets };
}

/**
 * A user file changed: a frame tells the app (you saved settings or keybindings in its
 * workbench), and the app tells the other frames, so every space's editor follows.
 */
export const USER_FILE_MESSAGE = 'strukt-editor-user-file';

/**
 * What an editor frame sends when you open a terminal in the workbench (⌃`, Terminal › New
 * Terminal): the app shows the space's terminal dock instead (ADR 0064).
 */
export const TERMINAL_MESSAGE = 'strukt-editor-terminal';

/** The workbench's commands that open or show its own terminal; the dock takes them. */
export const WORKBENCH_TERMINAL_COMMANDS: ReadonlySet<string> = new Set([
  'workbench.action.terminal.new',
  'workbench.action.terminal.toggleTerminal',
  'workbench.action.terminal.focus',
  'workbench.action.terminal.split',
  'workbench.action.terminal.newInActiveWorkspace',
  'workbench.action.terminal.newWithCwd',
  'workbench.action.terminal.newWithProfile',
  'workbench.action.terminal.openNativeConsole',
  'workbench.action.createTerminalEditor',
  'workbench.action.createTerminalEditorSide',
  'workbench.action.togglePanel.terminal',
  'terminal.focus',
]);

/**
 * Commands the workbench registers again later (New Terminal with Profile, each time it finds the
 * shells): a registration of ours would make that throw. They have no key of their own, and the frame's
 * command service still sends them to the dock.
 */
export const REREGISTERED: ReadonlySet<string> = new Set(['workbench.action.terminal.newWithProfile']);

export interface UserFileMessage {
  type: typeof USER_FILE_MESSAGE;
  file: UserFile;
  content: string;
}

/**
 * A user snippet file changed: you made, edited or deleted it in one space's editor (Configure
 * Snippets), and the other spaces' editors take it. `content` null means it was deleted.
 */
export const USER_SNIPPET_MESSAGE = 'strukt-editor-user-snippet';

export interface UserSnippetMessage {
  type: typeof USER_SNIPPET_MESSAGE;
  name: string;
  content: string | null;
}

/** Narrows untrusted data to a snippet message, or undefined. */
export function parseUserSnippetMessage(data: unknown): UserSnippetMessage | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const m = data as Record<string, unknown>;
  if (m.type !== USER_SNIPPET_MESSAGE) return undefined;
  if (typeof m.name !== 'string' || !SNIPPET_NAME.test(m.name)) return undefined;
  if (m.content !== null && (typeof m.content !== 'string' || m.content.length > USER_FILE_MAX))
    return undefined;
  return { type: USER_SNIPPET_MESSAGE, name: m.name, content: m.content };
}

/** Narrows untrusted data to a user file message, or undefined. */
export function parseUserFileMessage(data: unknown): UserFileMessage | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const m = data as Record<string, unknown>;
  if (m.type !== USER_FILE_MESSAGE) return undefined;
  if (m.file !== 'settings' && m.file !== 'keybindings') return undefined;
  if (typeof m.content !== 'string' || m.content.length > USER_FILE_MAX) return undefined;
  return { type: USER_FILE_MESSAGE, file: m.file, content: m.content };
}
