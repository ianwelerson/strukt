import {
  parseUserFileMessage,
  parseUserSnippetMessage,
  USER_FILE_MESSAGE,
  USER_SNIPPET_MESSAGE,
  type UserFileMessage,
  type UserSnippetMessage,
} from '@strukt/editor/workbench';

/**
 * Messages a host may send into an editor frame. The shell drives a few workbench actions
 * (show a view, open a file); everything else stays inside the workbench.
 */
export const HOST_COMMANDS = new Set([
  'workbench.view.explorer',
  'workbench.view.search',
  'workbench.view.scm',
  'workbench.view.extensions',
  'workbench.view.debug',
  'workbench.action.quickOpen',
  // A space's editor coming on screen takes the keys.
  'workbench.action.focusActiveEditorGroup',
  'workbench.action.files.save',
  'editor.action.formatDocument',
  'vscode.open',
  // Strukt's activity bar (D4.6) shows and hides the side bar and opens settings.
  'workbench.action.toggleSidebarVisibility',
  'workbench.action.closeSidebar',
  'workbench.action.openSettings',
  'workbench.action.togglePanel',
  // The panel's Run and Agent log tabs (strukt-vscode's view containers).
  'workbench.view.extension.strukt-run',
  'workbench.view.extension.strukt-agent',
  // The strukt-vscode extension's commands the app may run (see HOST_CALLABLE).
  'strukt.refresh',
  'strukt.turnDiff',
]);

export type HostMessage =
  | { type: 'strukt-editor-shown' }
  | { type: 'strukt-editor-command'; command: string; args?: unknown[] }
  | UserFileMessage
  | UserSnippetMessage;

/** Narrows an untrusted `message` payload to a host message the frame acts on. */
export function parseHostMessage(data: unknown): HostMessage | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const message = data as Record<string, unknown>;
  if (message.type === 'strukt-editor-shown') return { type: 'strukt-editor-shown' };
  // Settings or keybindings you changed in another space's editor.
  if (message.type === USER_FILE_MESSAGE) return parseUserFileMessage(data);
  // A snippet file you made, changed or deleted in another space's editor.
  if (message.type === USER_SNIPPET_MESSAGE) return parseUserSnippetMessage(data);
  if (message.type !== 'strukt-editor-command') return undefined;
  const { command, args } = message;
  if (typeof command !== 'string' || !HOST_COMMANDS.has(command)) return undefined;
  if (args !== undefined && !Array.isArray(args)) return undefined;
  return { type: 'strukt-editor-command', command, ...(args ? { args } : {}) };
}
