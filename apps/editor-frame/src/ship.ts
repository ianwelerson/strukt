import { getService, ICommandService } from '@codingame/monaco-vscode-api';
import { SHIP_MESSAGE, shipThroughStrukt } from './scmSpace';

/** Routes this frame's pushes to the app window (see `shipThroughStrukt`). */
export async function routePushes(): Promise<void> {
  if (window.parent === window) return;
  const commands = (await getService(ICommandService)) as unknown as {
    executeCommand: (id: string, ...args: unknown[]) => Promise<unknown>;
  };
  const execute = commands.executeCommand.bind(commands);
  commands.executeCommand = shipThroughStrukt(execute, (command) =>
    window.parent.postMessage({ type: SHIP_MESSAGE, command }, '*'),
  );
}
