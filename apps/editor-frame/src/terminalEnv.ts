import { WORKBENCH_TERMINAL_COMMANDS } from '@strukt/editor/workbench';
import { EnvironmentVariableMutatorType } from '@codingame/monaco-vscode-api/vscode/vs/platform/terminal/common/environmentVariable';
import type { IEnvironmentVariableMutator } from '@codingame/monaco-vscode-api/vscode/vs/platform/terminal/common/environmentVariable';
import { MANIFEST } from '@strukt/strukt-vscode';

/** The collection is the built-in extension's, as an extension's own terminal environment would be. */
export const TERMINAL_ENV_OWNER = `${MANIFEST.publisher}.${MANIFEST.name}`;

/**
 * The space's terminal environment as the workbench's mutators: each variable replaced when a
 * terminal starts. Kept in memory only: a frame sets it again on every load.
 */
export function terminalMutators(env: Record<string, string>): Map<string, IEnvironmentVariableMutator> {
  const map = new Map<string, IEnvironmentVariableMutator>();
  for (const [variable, value] of Object.entries(env))
    map.set(variable, {
      variable,
      value,
      type: EnvironmentVariableMutatorType.Replace,
      options: { applyAtProcessCreation: true },
    });
  return map;
}

export type Execute = (id: string, ...args: unknown[]) => Promise<unknown>;

/**
 * The workbench's terminal commands go to the app instead (ADR 0064): ⌃`, Terminal › New
 * Terminal and the rest open the space's terminal dock, so a space has one set of terminals.
 * Everything else runs as before.
 */
export function terminalsThroughStrukt(execute: Execute, open: () => void): Execute {
  return (id, ...args) => {
    if (!WORKBENCH_TERMINAL_COMMANDS.has(id)) return execute(id, ...args);
    open();
    return Promise.resolve(undefined);
  };
}
