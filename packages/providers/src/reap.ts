/**
 * Nothing an agent starts outlives the daemon that started it.
 *
 * The agent runs in a process group of its own (a new session), so the agent, its MCP servers
 * and anything else it starts in that group can be stopped together. A small watcher runs in
 * the same group and waits on a lifeline: a pipe on its fd 4 whose other end only the daemon
 * holds. When the daemon goes, however it goes, the pipe closes, the watcher reads end of file
 * and stops the group: SIGTERM, then SIGKILL after a grace. The agent itself never gets the
 * lifeline, so nothing it runs can keep the group alive by holding the pipe open.
 *
 * Claude keeps fd 3 for its MCP config pipe (`provider-claude/src/mcp.ts`).
 */
export const LIFELINE_FD = 4;

/** Seconds between the watcher's SIGTERM to the group and its SIGKILL. */
export const REAP_GRACE_S = 2;

/**
 * The watcher: ignores the SIGTERM it sends its own group, waits for the lifeline to close,
 * then stops the group. It carries `STRUKT_PROCESS=strukt`, so the memory governor never
 * touches it (ADR 0005), and has no stdio, so it holds none of the agent's pipes open.
 */
const WATCHER = `trap '' TERM; read -r _ <&${LIFELINE_FD}; kill -TERM 0; sleep ${REAP_GRACE_S}; kill -KILL 0`;

/**
 * The `/bin/sh -c` script an agent starts through: the watcher in the background with the
 * lifeline, then `exec` of the agent's own command (`"$@"`) without it. The agent keeps the
 * shell's pid, so the process the SDK holds is the agent.
 */
export const REAPER_SCRIPT = [
  `STRUKT_PROCESS=strukt /bin/sh -c "${WATCHER}" ${LIFELINE_FD}<&${LIFELINE_FD} </dev/null >/dev/null 2>&1 &`,
  `exec "$@" ${LIFELINE_FD}<&-`,
].join('\n');

/** The shell command and arguments that start `command args` with the watcher. */
export function reaperArgv(command: string, args: readonly string[]): [string, string[]] {
  return ['/bin/sh', ['-c', REAPER_SCRIPT, 'strukt-agent', command, ...args]];
}

/** Sends `signal` to the process group `pgid` leads. False when the group is already gone. */
export function killGroup(pgid: number | undefined, signal: NodeJS.Signals = 'SIGTERM'): boolean {
  if (!pgid) return false;
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    return false;
  }
}
