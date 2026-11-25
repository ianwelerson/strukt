/**
 * What a space's terminals get in their environment (R3-4). The editor's integrated terminal
 * runs on the editor server as you, outside the agent's sandbox, in the space's folder. These
 * variables make it the space's own: the same port the Run panel gets, and the markers the
 * governor reads to count the terminal toward the space and never freeze it.
 */
export interface TerminalSpace {
  id: string;
  portStart: number | null;
}

/** The marker values (see @strukt/governor's PROTECTED_MARKERS). */
export const TERMINAL_MARKER = 'terminal';

export function spaceTerminalEnv(space: TerminalSpace): Record<string, string> {
  return {
    STRUKT_SPACE_ID: space.id,
    STRUKT_PROCESS: TERMINAL_MARKER,
    ...(space.portStart ? { PORT: String(space.portStart) } : {}),
  };
}
