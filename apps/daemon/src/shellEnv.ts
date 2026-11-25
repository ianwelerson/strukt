import { fallbackPath, mergePaths, readLoginShellEnv, type ShellRunner } from '@strukt/shared';

/** How long the engine waits for your login shell before it starts with the usual folders. */
export const SHELL_WAIT_MS = 2000;

/** Your login shell's variables, once read: what agents' shells start from (agentShellEnv). */
let shellVars: Readonly<Record<string, string>> | null = null;

/** Your login shell's variables, or null before (or without) an answer from it. Unfiltered. */
export const loginShellVars = (): Readonly<Record<string, string>> | null => shellVars;

/**
 * Puts your terminal's PATH on the engine and keeps the rest of your login shell's variables for
 * agents' shells. The usual tool folders go on at once. The login shell is read without blocking:
 * when it answers within {@link SHELL_WAIT_MS} the engine starts with its PATH, and a slower
 * shell's answer is taken when it comes (up to the reader's timeout), so a heavy profile neither
 * delays the start nor leaves the engine with macOS's bare PATH.
 */
export async function adoptLoginShellPath(
  env: NodeJS.ProcessEnv = process.env,
  options: { run?: ShellRunner; waitMs?: number; timeoutMs?: number } = {},
): Promise<void> {
  env.PATH = mergePaths(env.PATH, fallbackPath(env));
  const read = readLoginShellEnv({ ...env }, options).then((vars) => {
    if (!vars) return;
    shellVars = vars;
    env.PATH = mergePaths(vars.PATH ?? '', env.PATH);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    read,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, options.waitMs ?? SHELL_WAIT_MS);
      timer.unref?.();
    }),
  ]);
  clearTimeout(timer);
}
