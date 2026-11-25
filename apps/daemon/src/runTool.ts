/**
 * The run_app tool: the space's run command (the editor's Run tab, like `pnpm dev`) for its
 * agent. The agent sees whether it runs, on which port and its latest output, the same lines you
 * see, and can start, restart or stop it. It is one process for you both: what the agent starts
 * shows in the Run tab, and a server you started is one the agent can read.
 *
 * The command runs as you, outside the agent's sandbox (it is your own Run), with code the agent
 * may have changed. So starting asks you first with a card. Reading and stopping don't.
 */
import type { RunControl, RunStatus } from '@strukt/api';
import type { HostTool, HostToolResult } from '@strukt/providers';
import { z } from 'zod';

export const RUN_TOOL = 'run_app';

/** How long a start waits for the first output before answering. */
export const RUN_TOOL_SETTLE_MS = 4_000;
/** The most output lines the agent gets in one answer. */
export const RUN_TOOL_MAX_LINES = 400;

export const RunAppArgs = z
  .object({
    action: z.enum(['status', 'start', 'restart', 'stop']).default('status'),
    /** Output lines to return, newest last. */
    lines: z.number().int().min(0).max(RUN_TOOL_MAX_LINES).default(80),
    /** Only lines after this number (the `last line` of an earlier answer). */
    after: z.number().int().min(0).optional(),
  })
  .strict();

export interface RunToolDeps {
  run: Pick<RunControl, 'start' | 'stop' | 'restart' | 'status'>;
  /** The run command, folder and port of the space, or why there is none. */
  input: () => { command: string; cwd: string; port: number | null } | { error: string };
  /** Asks you in the space's Needs you. */
  approve: (request: {
    title: string;
    body: string;
    detail: string;
  }) => Promise<{ allow: boolean; message?: string }>;
  wait?: (ms: number) => Promise<void>;
}

const STATES: Record<RunStatus['state'], string> = {
  idle: 'has not run yet',
  running: 'is running',
  stopped: 'was stopped',
  exited: 'exited',
  failed: 'failed',
};

function describe(status: RunStatus, lines: number, after?: number): string {
  const head = status.command
    ? `${status.command} ${STATES[status.state]}${status.exitCode !== null && status.state !== 'running' ? ` (exit ${status.exitCode})` : ''}.`
    : "The project's run command has not run yet in this space.";
  const port = status.port
    ? ` PORT is ${status.port}, so it is usually at http://localhost:${status.port}.`
    : '';
  const shown = lines ? status.lines.filter((l) => after === undefined || l.seq > after).slice(-lines) : [];
  const body = shown.length
    ? `\nOutput (last line ${status.lastSeq}):\n${shown.map((l) => l.text).join('\n')}`
    : lines
      ? '\nNo output yet.'
      : '';
  return `${head}${port}${body}`;
}

/** The tool for one space. */
export function runAppTool(deps: RunToolDeps, spaceId: string): HostTool {
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return {
    name: RUN_TOOL,
    description:
      "The project's run command in this space (its dev server, like pnpm dev), shared with the user's Run tab. " +
      'action status (default) says whether it runs, its port and its latest output lines; pass after with the last line number to get only new lines. ' +
      'start and restart ask the user first, since it runs as them outside the sandbox. stop stops it and everything it started. ' +
      'For other long-running commands, use the shell in the background.',
    input: RunAppArgs,
    readOnly: false,
    async run(raw): Promise<HostToolResult> {
      const parsed = RunAppArgs.safeParse(raw ?? {});
      if (!parsed.success)
        return {
          text: 'Give action as status, start, restart or stop, and lines as a number.',
          isError: true,
        };
      const { action, lines, after } = parsed.data;
      if (action === 'status') return { text: describe(deps.run.status(spaceId), lines, after) };
      if (action === 'stop') {
        const before = deps.run.status(spaceId);
        if (before.state !== 'running') return { text: describe(before, Math.min(lines, 20)) };
        return { text: describe(await deps.run.stop(spaceId), Math.min(lines, 20)) };
      }
      const input = deps.input();
      if ('error' in input) return { text: input.error, isError: true };
      const current = deps.run.status(spaceId);
      if (action === 'start' && current.state === 'running')
        return { text: `Already running. ${describe(current, lines, after)}` };
      const answer = await deps.approve({
        title: `${action === 'restart' ? 'Restart' : 'Start'} ${input.command}?`,
        body: `The agent wants to ${action} the project's run command in this space. It runs as you, outside the sandbox, with the space's port, and shows in the Run tab.`,
        detail: input.command,
      });
      if (!answer.allow)
        return {
          text: `The user didn't allow it. Nothing was started.${answer.message ? ` They said: ${answer.message}` : ''}`,
          isError: true,
        };
      const from = current.lastSeq;
      if (action === 'restart') await deps.run.restart(spaceId, input);
      else deps.run.start(spaceId, input);
      await wait(RUN_TOOL_SETTLE_MS);
      return { text: describe(deps.run.status(spaceId), lines, from) };
    },
  };
}
