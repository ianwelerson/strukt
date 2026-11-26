/**
 * Process groups the engine started (Run commands, setup commands). When the engine exits, even
 * after a crash, it stops them: nothing it started keeps running without it.
 */
const groups = new Set<number>();
let hooked = false;

export function stopTrackedGroups(): void {
  for (const pid of groups) {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      // Gone already.
    }
  }
  groups.clear();
}

/** Remembers a detached child's group until it exits. */
export function trackGroup(child: { pid?: number; once(event: 'exit', fn: () => void): unknown }): void {
  const pid = child.pid;
  if (!pid || typeof child.once !== 'function') return;
  if (!hooked) {
    hooked = true;
    process.on('exit', stopTrackedGroups);
  }
  groups.add(pid);
  child.once('exit', () => groups.delete(pid));
}
