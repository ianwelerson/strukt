/** @strukt/strukt-vscode: the built-in VS Code extension (AI changes, decorations, commands). */
export const PACKAGE = '@strukt/strukt-vscode' as const;
export * from './protocol';
export { workspaceDeps, workspaceGlobs } from './views';
export { createChannel, REQUEST_TIMEOUT_MS, type ChannelTransport, type StruktChannel } from './channel';
export { AI_CHANGES_VIEW, COMMANDS, EXTENSION_ID, HOST_CALLABLE, MANIFEST } from './manifest';
export { askWhyDraft, hunkLines, hunkTitle, REFRESH_MS, TURN_SCHEME } from './changes';
export {
  activate,
  fileDraft,
  relativePath,
  selectionDraft,
  type ActivateOptions,
  type VsCode,
} from './extension';
