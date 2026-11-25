import { getService, ICommandService } from '@codingame/monaco-vscode-api';
import { CommandsRegistry } from '@codingame/monaco-vscode-api/vscode/vs/platform/commands/common/commands';
import { REREGISTERED, TERMINAL_MESSAGE, WORKBENCH_TERMINAL_COMMANDS } from '@strukt/editor/workbench';
import { terminalsThroughStrukt, type Execute } from './terminalEnv';

/**
 * Routes this frame's terminal commands to the app window, which opens the space's terminal dock
 * (ADR 0064). Each command is registered again here, after the workbench's own: the newest
 * registration of an id is the one that runs, so ⌃`, the Terminal menu and the command palette
 * all reach the dock. Wrapping the command service alone missed the keyboard, which dispatches
 * to the registered handler.
 */
export async function routeTerminals(): Promise<void> {
  if (window.parent === window) return;
  const open = () => window.parent.postMessage({ type: TERMINAL_MESSAGE }, '*');
  for (const id of WORKBENCH_TERMINAL_COMMANDS)
    if (!REREGISTERED.has(id)) CommandsRegistry.registerCommand(id, () => open());
  const commands = (await getService(ICommandService)) as unknown as { executeCommand: Execute };
  const execute = commands.executeCommand.bind(commands);
  commands.executeCommand = terminalsThroughStrukt(execute, open);
}
