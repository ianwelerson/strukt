/**
 * Tells the agent what to do when a shell command in a space failed on something agents never get
 * (a key, a token, a write outside the space). The hint goes with the command's result, so Claude
 * takes another way or asks the user instead of trying the same thing again.
 */
import type { HookCallbackMatcher, HookJSONOutput, Options } from '@anthropic-ai/claude-agent-sdk';
import { hooksProblem } from '@strukt/git';
import { agentShellHint } from '@strukt/shared';

/** The tools whose output is a shell's. */
const SHELL_TOOLS = new Set(['Bash', 'BashOutput']);

/** The text of a shell tool's result, whatever shape it came in. */
export function shellOutputText(response: unknown): string {
  if (typeof response === 'string') return response;
  if (!response || typeof response !== 'object') return '';
  const r = response as Record<string, unknown>;
  const parts = ['stdout', 'stderr', 'output', 'error'].map((k) => r[k]).filter((v) => typeof v === 'string');
  return parts.length ? parts.join('\n') : JSON.stringify(response);
}

/** The command a shell tool ran, when its input names one. */
export function commandOf(input: unknown): string | undefined {
  const command = input && typeof input === 'object' ? (input as { command?: unknown }).command : undefined;
  return typeof command === 'string' ? command : undefined;
}

/** A shell command that makes a git commit (`git commit`, `git -C x commit -am …`). */
export const COMMITS = /(^|[;&|(\s])git(\s+(-C\s+\S+|-c\s+\S+|--?[\w-]+(=\S+)?))*\s+commit\b/;

/**
 * What the agent is told when git skipped the hooks of the commit it just made: the space is
 * missing its hooks folder, so git ran none and said nothing. Null when hooks ran.
 */
export async function skippedHooksHint(
  command: string,
  cwd: string,
  find: typeof hooksProblem = hooksProblem,
): Promise<string | null> {
  if (!COMMITS.test(command)) return null;
  const problem = await find(cwd).catch(() => null);
  if (!problem) return null;
  return `Strukt: Git hooks didn't run for this commit. ${problem.path} is missing in this space, so git skipped them without a word. Tell the user: Set up hooks in the space's details fixes it. Then run the project's pre-commit checks yourself or amend after the fix. Never pass --no-verify.`;
}

/** The hooks that add the hint, for a sandboxed session. */
export function shellHintHooks(
  home: string,
  options: { hooks?: typeof hooksProblem } = {},
): NonNullable<Options['hooks']> {
  const context = (
    event: 'PostToolUse' | 'PostToolUseFailure',
    text: string,
    command: string | undefined,
    extra: string | null = null,
  ): HookJSONOutput => {
    const hint = [agentShellHint(text, home, command), extra].filter(Boolean).join('\n');
    return hint ? { hookSpecificOutput: { hookEventName: event, additionalContext: hint } } : {};
  };
  const matcher: HookCallbackMatcher = {
    hooks: [
      async (input) => {
        if (input.hook_event_name === 'PostToolUse' && SHELL_TOOLS.has(input.tool_name))
          return context(
            'PostToolUse',
            shellOutputText(input.tool_response),
            commandOf(input.tool_input),
            input.tool_name === 'Bash'
              ? await skippedHooksHint(commandOf(input.tool_input) ?? '', input.cwd, options.hooks)
              : null,
          );
        if (input.hook_event_name === 'PostToolUseFailure' && SHELL_TOOLS.has(input.tool_name))
          return context('PostToolUseFailure', input.error, commandOf(input.tool_input));
        return {};
      },
    ],
  };
  return { PostToolUse: [matcher], PostToolUseFailure: [matcher] };
}

/** Adds the hint hooks to a session's options, keeping the hooks already there. */
export function withShellHints(options: Options, home: string): Options {
  const hooks = { ...options.hooks };
  for (const [event, matchers] of Object.entries(shellHintHooks(home)) as [
    keyof NonNullable<Options['hooks']>,
    HookCallbackMatcher[],
  ][])
    hooks[event] = [...(hooks[event] ?? []), ...matchers];
  options.hooks = hooks;
  return options;
}
