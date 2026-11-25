/**
 * The permission bridge (D7.5): Strukt's tool permit on the Agent SDK's two entry points.
 *
 * - A `PreToolUse` hook runs for every tool call, edits included. The guard's `allow` and
 *   `deny` are final there; `ask` falls through to the permission callback.
 * - `canUseTool` turns that `ask` into an approval card and waits for your answer. It also
 *   answers Claude's own AskUserQuestion tool through question cards.
 * - `onElicitation` shows an MCP server's request for input as question cards.
 */
import type {
  CanUseTool,
  HookCallbackMatcher,
  HookJSONOutput,
  Options,
} from '@anthropic-ai/claude-agent-sdk';
import type { QuestionPrompt, ToolPermit } from '@strukt/providers';
import { elicitationHandler } from './elicit';

const ASK_TOOL = 'AskUserQuestion';

function questionsOf(input: Record<string, unknown>): QuestionPrompt[] {
  const list = Array.isArray(input.questions) ? input.questions : [];
  return list.flatMap((q) => {
    if (!q || typeof q !== 'object') return [];
    const r = q as Record<string, unknown>;
    if (typeof r.question !== 'string') return [];
    const options = Array.isArray(r.options)
      ? r.options.flatMap((o) =>
          o && typeof o === 'object' && typeof (o as Record<string, unknown>).label === 'string'
            ? [
                {
                  label: (o as { label: string }).label,
                  ...(typeof (o as Record<string, unknown>).description === 'string'
                    ? { description: (o as { description: string }).description }
                    : {}),
                },
              ]
            : [],
        )
      : [];
    return [{ question: r.question, options, multiSelect: r.multiSelect === true }];
  });
}

const decide = (decision: 'allow' | 'deny' | 'ask', reason?: string): HookJSONOutput => ({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: decision,
    ...(reason ? { permissionDecisionReason: reason } : {}),
  },
});

/** The SDK options that route every tool call through the permit. */
export function permitOptions(permit: ToolPermit): Pick<Options, 'hooks' | 'canUseTool' | 'onElicitation'> {
  const preToolUse: HookCallbackMatcher = {
    hooks: [
      async (input) => {
        if (input.hook_event_name !== 'PreToolUse') return {};
        // Claude's question tool needs the permission callback to collect answers.
        if (input.tool_name === ASK_TOOL) return {};
        const toolInput = (input.tool_input ?? {}) as Record<string, unknown>;
        try {
          const v = permit.check({ tool: input.tool_name, input: toolInput, id: input.tool_use_id });
          return v.decision === 'allow' ? decide('allow') : decide(v.decision, v.reason);
        } catch {
          return decide('deny', 'Strukt could not check this tool call.');
        }
      },
    ],
  };

  const canUseTool: CanUseTool = async (toolName, input, { signal, toolUseID }) => {
    if (toolName === ASK_TOOL) {
      const answers = await permit.ask(questionsOf(input), signal);
      if (!answers)
        return { behavior: 'deny', message: 'You dismissed the question. Go with your recommendation.' };
      return { behavior: 'allow', updatedInput: { ...input, answers } };
    }
    const call = { tool: toolName, input, id: toolUseID };
    let verdict;
    try {
      verdict = permit.check(call);
    } catch {
      return { behavior: 'deny', message: 'Strukt could not check this tool call.' };
    }
    // The callback can be reached without the hook (rules, modes): the guard still decides.
    if (verdict.decision === 'deny') return { behavior: 'deny', message: verdict.reason };
    if (verdict.decision === 'allow') return { behavior: 'allow', updatedInput: input };
    const answer = await permit.approve(call, verdict.reason, signal);
    return answer.allow
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: answer.message ?? 'You didn’t allow this. Find another way or ask.' };
  };

  // An MCP server's request for input becomes question cards too (elicit.ts).
  return { hooks: { PreToolUse: [preToolUse] }, canUseTool, onElicitation: elicitationHandler(permit) };
}
