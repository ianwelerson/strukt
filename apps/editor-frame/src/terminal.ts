import { getService } from '@codingame/monaco-vscode-api';
import { IEnvironmentVariableService } from '@codingame/monaco-vscode-api/vscode/vs/workbench/contrib/terminal/common/environmentVariable.service';
import { TERMINAL_ENV_OWNER, terminalMutators } from './terminalEnv';

/**
 * Gives every terminal opened in this editor the space's environment (R3-4): its port and the
 * markers the governor reads. It goes in through the workbench's environment service, the way an
 * extension's terminal environment does, not through the terminal settings (setting those as
 * the workbench started stalled it).
 */
export async function applyTerminalEnv(env: Record<string, string> | undefined): Promise<void> {
  if (!env || !Object.keys(env).length) return;
  const service = await getService(IEnvironmentVariableService);
  service.set(TERMINAL_ENV_OWNER, { map: terminalMutators(env) });
}
