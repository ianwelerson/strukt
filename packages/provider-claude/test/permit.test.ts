import type { HookInput } from '@anthropic-ai/claude-agent-sdk';
import type { PermitVerdict, ToolPermit } from '@strukt/providers';
import { describe, expect, it, vi } from 'vitest';
import { permitOptions, sessionSdkOptions } from '../src/index';

function fakePermit(
  verdicts: Record<string, PermitVerdict>,
  allow = true,
): ToolPermit & { approvals: string[] } {
  const approvals: string[] = [];
  return {
    approvals,
    check: (call) => verdicts[String(call.input.command ?? call.tool)] ?? { decision: 'allow' },
    approve: async (call, reason) => {
      approvals.push(`${call.tool}:${reason}`);
      return allow ? { allow: true } : { allow: false, message: 'No.' };
    },
    ask: async (qs) => Object.fromEntries(qs.map((q) => [q.question, q.options[0]!.label])),
  };
}

const pre = (tool: string, input: Record<string, unknown>) =>
  ({
    hook_event_name: 'PreToolUse',
    tool_name: tool,
    tool_input: input,
    tool_use_id: 'tu1',
    session_id: 's',
    transcript_path: '',
    cwd: '/w',
  }) as unknown as HookInput;

const signal = new AbortController().signal;
const opts = { signal, toolUseID: 'tu1', requestId: 'r' } as never;

describe('permission bridge', () => {
  const permit = fakePermit({
    'git status': { decision: 'allow' },
    'git push': { decision: 'deny', reason: 'Pushes go through Strukt.' },
    'curl x': { decision: 'ask', reason: 'curl isn’t on the list.' },
  });
  const { hooks, canUseTool } = permitOptions(permit);
  const hook = hooks!.PreToolUse![0]!.hooks[0]!;

  it('decides every call in a PreToolUse hook, edits included', async () => {
    const out = async (cmd: string) =>
      ((await hook(pre('Bash', { command: cmd }), 'tu1', { signal })) as { hookSpecificOutput: unknown })
        .hookSpecificOutput;
    expect(await out('git status')).toMatchObject({ permissionDecision: 'allow' });
    expect(await out('git push')).toMatchObject({
      permissionDecision: 'deny',
      permissionDecisionReason: 'Pushes go through Strukt.',
    });
    expect(await out('curl x')).toMatchObject({ permissionDecision: 'ask' });
    expect(await hook(pre('AskUserQuestion', {}), 'tu1', { signal })).toEqual({});
  });

  it('turns ask into an approval card and waits for the answer', async () => {
    expect(await canUseTool!('Bash', { command: 'curl x' }, opts)).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'curl x' },
    });
    expect(permit.approvals).toEqual(['Bash:curl isn’t on the list.']);
    const no = permitOptions(fakePermit({ 'curl x': { decision: 'ask', reason: 'r' } }, false)).canUseTool!;
    expect(await no('Bash', { command: 'curl x' }, opts)).toEqual({ behavior: 'deny', message: 'No.' });
  });

  it('still refuses what the guard denies when the callback is reached directly', async () => {
    expect(await canUseTool!('Bash', { command: 'git push' }, opts)).toEqual({
      behavior: 'deny',
      message: 'Pushes go through Strukt.',
    });
  });

  it('answers AskUserQuestion through question cards', async () => {
    const input = {
      questions: [
        {
          question: 'Which store?',
          header: 'Store',
          multiSelect: false,
          options: [
            { label: 'Redis', description: 'x' },
            { label: 'Postgres', description: 'y' },
          ],
        },
      ],
    };
    expect(await canUseTool!('AskUserQuestion', input, opts)).toEqual({
      behavior: 'allow',
      updatedInput: { ...input, answers: { 'Which store?': 'Redis' } },
    });
  });

  it('fails closed when the guard throws', async () => {
    const broken = permitOptions({
      ...permit,
      check: vi.fn(() => {
        throw new Error('x');
      }),
    });
    const out = (await broken.hooks!.PreToolUse![0]!.hooks[0]!(pre('Bash', { command: 'ls' }), 'tu1', {
      signal,
    })) as {
      hookSpecificOutput: { permissionDecision: string };
    };
    expect(out.hookSpecificOutput.permissionDecision).toBe('deny');
    expect((await broken.canUseTool!('Bash', { command: 'ls' }, opts))?.behavior).toBe('deny');
  });

  it('switches the SDK from accept-edits to the permit', () => {
    expect(sessionSdkOptions({ cwd: '/w', model: 'm' }).permissionMode).toBe('acceptEdits');
    const gated = sessionSdkOptions({ cwd: '/w', model: 'm', toolPermit: permit });
    expect(gated.permissionMode).toBe('default');
    expect(gated.canUseTool).toBeTypeOf('function');
    expect(gated.hooks?.PreToolUse).toHaveLength(1);
    expect(
      sessionSdkOptions({ cwd: '/w', model: 'm', toolPermit: permit, readOnly: true }).permissionMode,
    ).toBe('plan');
  });
});
