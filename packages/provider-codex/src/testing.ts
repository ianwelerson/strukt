/** The fake app-server, the replay player and a provider on them, for tests in any package. */
import path from 'node:path';
import type { CodexProviderOptions } from './provider';

/** The fake app-server's file: Node runs it as is. */
export const FAKE_CODEX = path.join(import.meta.dirname, 'fake-app-server.ts');
/** The replay player's file: it plays back a recorded app-server from `REPLAY_FILE`. */
export const REPLAY_CODEX = path.join(import.meta.dirname, 'replay-app-server.ts');

/** Options that start the fake (or the replay player) with this process's Node. */
export function fakeCodexOptions(
  file: string = FAKE_CODEX,
): Pick<CodexProviderOptions, 'command' | 'commandArgs'> {
  return { command: process.execPath, commandArgs: [file] };
}

export { readReplay, replaySteps, type ReplayLine, type ReplayStep } from './replay-app-server';
