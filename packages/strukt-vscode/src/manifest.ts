/**
 * The extension's manifest, as `registerExtension` takes it. Built in: it ships with the frame,
 * runs in the frame's own (local) extension host and never comes from a gallery.
 */
export const EXTENSION_ID = 'strukt.strukt-vscode';

/** The AI's changes, a view under Source Control (not a repository of its own). */
export const AI_CHANGES_VIEW = 'strukt.aiChanges';

export const COMMANDS = {
  refresh: 'strukt.refresh',
  keepHunk: 'strukt.keepHunk',
  revertHunk: 'strukt.revertHunk',
  askWhy: 'strukt.askWhy',
  turnDiff: 'strukt.turnDiff',
  sendSelection: 'strukt.sendSelectionToAi',
  askAboutFile: 'strukt.askAboutFile',
  createTicket: 'strukt.createTicket',
  runStart: 'strukt.runStart',
  runStop: 'strukt.runStop',
  runRestart: 'strukt.runRestart',
} as const;

/** Commands the app may run in the frame (on top of the frame's own allowlist). */
export const HOST_CALLABLE = [COMMANDS.refresh, COMMANDS.turnDiff] as const;

export const MANIFEST = {
  name: 'strukt-vscode',
  publisher: 'strukt',
  displayName: 'Strukt',
  description: "The AI's changes, Keep and Revert per hunk, and asking the AI about your code.",
  version: '0.0.0',
  engines: { vscode: '*' },
  activationEvents: ['*'],
  contributes: {
    commands: [
      { command: COMMANDS.refresh, title: 'Refresh AI changes', category: 'Strukt', icon: '$(refresh)' },
      { command: COMMANDS.keepHunk, title: 'Keep this AI change', category: 'Strukt' },
      { command: COMMANDS.revertHunk, title: 'Revert this AI change', category: 'Strukt' },
      { command: COMMANDS.askWhy, title: 'Ask the AI why it made this change', category: 'Strukt' },
      {
        command: COMMANDS.turnDiff,
        title: "Show the latest turn's diff",
        category: 'Strukt',
        icon: '$(diff-multiple)',
      },
      { command: COMMANDS.sendSelection, title: 'Send selection to AI', category: 'Strukt' },
      { command: COMMANDS.askAboutFile, title: 'Ask the AI about this file', category: 'Strukt' },
      { command: COMMANDS.createTicket, title: 'Create ticket', category: 'Strukt' },
      { command: COMMANDS.runStart, title: 'Run', category: 'Strukt', icon: '$(play)' },
      { command: COMMANDS.runStop, title: 'Stop', category: 'Strukt', icon: '$(debug-stop)' },
      { command: COMMANDS.runRestart, title: 'Restart', category: 'Strukt', icon: '$(debug-restart)' },
    ],
    viewsContainers: {
      panel: [
        { id: 'strukt-run', title: 'Run', icon: '$(play)' },
        { id: 'strukt-agent', title: 'Agent log', icon: '$(sparkle)' },
      ],
    },
    views: {
      explorer: [{ id: 'strukt.linkedPackages', name: 'Linked packages', when: 'strukt.hasLinkedPackages' }],
      'strukt-run': [{ id: 'strukt.run', name: 'Run' }],
      'strukt-agent': [{ id: 'strukt.agentLog', name: 'Agent log' }],
      scm: [{ id: AI_CHANGES_VIEW, name: 'AI changes' }],
    },
    viewsWelcome: [
      {
        view: 'strukt.run',
        contents:
          "Runs the project's run command in this space, with the space's ports.\n[Run](command:strukt.runStart)",
      },
    ],
    menus: {
      'editor/context': [
        { command: COMMANDS.sendSelection, when: 'editorHasSelection', group: 'strukt@1' },
        { command: COMMANDS.askAboutFile, group: 'strukt@2' },
        { command: COMMANDS.createTicket, group: 'strukt@3' },
      ],
      'view/title': [
        {
          command: COMMANDS.runStart,
          when: 'view == strukt.run && strukt.runState != running',
          group: 'navigation@1',
        },
        {
          command: COMMANDS.runRestart,
          when: 'view == strukt.run && strukt.runState == running',
          group: 'navigation@1',
        },
        {
          command: COMMANDS.runStop,
          when: 'view == strukt.run && strukt.runState == running',
          group: 'navigation@2',
        },
        { command: COMMANDS.turnDiff, when: `view == ${AI_CHANGES_VIEW}`, group: 'navigation@1' },
        { command: COMMANDS.refresh, when: `view == ${AI_CHANGES_VIEW}`, group: 'navigation@2' },
      ],
      commandPalette: [
        { command: COMMANDS.keepHunk, when: 'false' },
        { command: COMMANDS.revertHunk, when: 'false' },
        { command: COMMANDS.askWhy, when: 'false' },
      ],
    },
  },
};
