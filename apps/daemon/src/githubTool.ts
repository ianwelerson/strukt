/**
 * The github tool (ADR 0056): read-only gh commands for a space's agent, run as you outside the
 * sandbox. In the sandbox gh has no sign-in (its token is in your Keychain or ~/.config/gh, which
 * agents can't read, since an agent could print it). Strukt runs the commands that only read, in
 * the space's folder so gh finds the repository, and gives back the output. The token never
 * reaches the agent.
 */
import { execFile } from 'node:child_process';
import { githubReadOnly } from '@strukt/policy';
import type { HostTool, HostToolResult } from '@strukt/providers';
import { resolveCommand } from '@strukt/shared';
import { z } from 'zod';

export const GITHUB_TOOL = 'github';

/** How long one gh command may run. */
export const GITHUB_TIMEOUT_MS = 60_000;
/** The most output the agent gets back. */
export const GITHUB_MAX_OUTPUT = 60_000;

export const GithubArgs = z
  .object({
    /** gh's arguments, one word each: ["pr", "view", "12", "--json", "title,body"]. */
    args: z.array(z.string().max(4000)).min(1).max(60),
  })
  .strict();

/** Runs gh. Tests pass a fake. */
export type GhRunner = (
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
) => Promise<{ code: number; stdout: string; stderr: string }>;

const runGh: GhRunner = (command, args, { cwd, env, timeoutMs }) =>
  new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { cwd, env, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        resolve({
          code,
          stdout: String(stdout),
          stderr: String(stderr || (error && !stdout ? error.message : '')),
        });
      },
    );
  });

const cut = (text: string) =>
  text.length > GITHUB_MAX_OUTPUT
    ? `${text.slice(0, GITHUB_MAX_OUTPUT)}\n[Cut at ${GITHUB_MAX_OUTPUT.toLocaleString('en-US')} characters. Narrow it with --json, --jq or -L.]`
    : text;

/** The tool for one space: gh runs in `cwd()`, the space's folder. */
export function githubTool(
  cwd: () => string | null,
  options: {
    env?: NodeJS.ProcessEnv;
    run?: GhRunner;
    /** Where gh is. Default: the PATH, read again each call. */
    find?: (env: NodeJS.ProcessEnv) => Promise<string | null>;
  } = {},
): HostTool {
  return {
    name: GITHUB_TOOL,
    description:
      "Runs a read-only GitHub CLI (gh) command as the user, in this space's folder. Use it instead " +
      'of gh in the shell, which has no GitHub sign-in in a space. Pass the words after gh as args: ' +
      '["pr", "view", "12", "--json", "title,body"]. Reads only: pr view, list, diff, checks, status; ' +
      'issue view, list; run view, list; workflow view, list; repo view; release view, list; label list; ' +
      'search; auth status; api with GET. Ask the user for anything that changes GitHub.',
    input: GithubArgs,
    readOnly: true,
    run: async (raw): Promise<HostToolResult> => {
      const parsed = GithubArgs.safeParse(raw ?? {});
      if (!parsed.success)
        return { text: 'Give args as a list of words, like ["pr", "list"].', isError: true };
      const args = parsed.data.args;
      const verdict = githubReadOnly(args);
      if (!verdict.ok) return { text: verdict.reason, isError: true };
      const folder = cwd();
      if (!folder) return { text: 'This space has no folder yet.', isError: true };
      const env = options.env ?? process.env;
      const command = options.find ? await options.find(env) : (await resolveCommand('gh', env)).command;
      if (!command)
        return {
          text: "gh isn't installed on this Mac. Ask the user to install the GitHub CLI.",
          isError: true,
        };
      const r = await (options.run ?? runGh)(command, args, {
        cwd: folder,
        // No prompts, colors or update notices: the agent reads plain text.
        env: { ...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', CLICOLOR: '0' },
        timeoutMs: GITHUB_TIMEOUT_MS,
      });
      if (r.code !== 0)
        return {
          text: cut(`gh ${args.join(' ')} failed (exit ${r.code}).\n${r.stderr || r.stdout}`.trim()),
          isError: true,
        };
      return { text: cut(r.stdout || r.stderr || '(no output)') };
    },
  };
}
