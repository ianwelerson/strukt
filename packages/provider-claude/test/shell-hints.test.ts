import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import {
  COMMITS,
  shellHintHooks,
  shellOutputText,
  skippedHooksHint,
  withShellHints,
} from '../src/shellHints';

const signal = new AbortController().signal;
const base = { session_id: 's', transcript_path: '/t', cwd: '/w' };

describe('hints for a failed shell command in a space', () => {
  it('adds what to do to the result of a command the sandbox or a missing key stopped', async () => {
    const pre = { hooks: [async () => ({})] };
    const options = withShellHints({ hooks: { PreToolUse: [pre] } } as Options, '/Users/me');
    expect(options.hooks?.PreToolUse).toEqual([pre]);
    const post = options.hooks!.PostToolUse![0]!.hooks[0] as HookCallback;
    const out = await post(
      {
        ...base,
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'git fetch' },
        tool_response: { stdout: '', stderr: 'git@github.com: Permission denied (publickey).' },
        tool_use_id: 't1',
      },
      't1',
      { signal },
    );
    expect(out).toMatchObject({
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        additionalContext: expect.stringMatching(/ssh-add/),
      },
    });
    const fail = options.hooks!.PostToolUseFailure![0]!.hooks[0] as HookCallback;
    expect(
      await fail(
        {
          ...base,
          hook_event_name: 'PostToolUseFailure',
          tool_name: 'Bash',
          tool_input: {},
          tool_use_id: 't2',
          error: 'cat: /Users/me/.npmrc: Operation not permitted',
        },
        't2',
        { signal },
      ),
    ).toMatchObject({ hookSpecificOutput: { additionalContext: expect.stringContaining('~/.npmrc') } });
    // The command counts too: a failed gh pr create is pointed at the open_draft_pr tool.
    expect(
      await fail(
        {
          ...base,
          hook_event_name: 'PostToolUseFailure',
          tool_name: 'Bash',
          tool_input: { command: 'gh pr create --draft --title T --body B' },
          tool_use_id: 't4',
          error: 'To get started with GitHub CLI, please run:  gh auth login',
        },
        't4',
        { signal },
      ),
    ).toMatchObject({ hookSpecificOutput: { additionalContext: expect.stringMatching(/open_draft_pr/) } });
    // Other tools and clean output get nothing.
    expect(
      await post(
        {
          ...base,
          hook_event_name: 'PostToolUse',
          tool_name: 'Read',
          tool_input: {},
          tool_response: 'Permission denied (publickey)',
          tool_use_id: 't3',
        },
        't3',
        { signal },
      ),
    ).toEqual({});
    expect(
      await post(
        {
          ...base,
          hook_event_name: 'PostToolUse',
          tool_name: 'Bash',
          tool_input: {},
          tool_response: { stdout: 'ok' },
          tool_use_id: 't4',
        },
        't4',
        { signal },
      ),
    ).toEqual({});
  });

  it('reads the text of any shape of shell result', () => {
    expect(shellOutputText('plain')).toBe('plain');
    expect(shellOutputText({ stdout: 'a', stderr: 'b' })).toBe('a\nb');
    expect(shellOutputText(null)).toBe('');
  });
});

describe('a commit whose hooks git skipped', () => {
  it('finds commits in the command', () => {
    for (const c of [
      'git commit -m x',
      'git add . && git commit -am "x"',
      'git -C app commit',
      'cd a; git commit',
    ])
      expect(COMMITS.test(c)).toBe(true);
    for (const c of ['git status', 'git log --grep commit', 'echo commit', 'gitcommit'])
      expect(COMMITS.test(c)).toBe(false);
  });

  it('tells the agent when the space is missing its hooks folder, and nothing when hooks ran', async () => {
    const missing = async () => ({ path: '.husky/_', from: '/main/.husky/_' });
    const hint = await skippedHooksHint('git commit -m x', '/w', missing);
    expect(hint).toMatch(/\.husky\/_ is missing/);
    expect(hint).toMatch(/Never pass --no-verify/);
    expect(await skippedHooksHint('git commit -m x', '/w', async () => null)).toBeNull();
    expect(await skippedHooksHint('git status', '/w', missing)).toBeNull();
  });

  it('adds it to the commit result', async () => {
    const options = withShellHints({} as Options, '/Users/me');
    // Real hooks check: '/w' is no repository, so nothing is said.
    const post = options.hooks!.PostToolUse![0]!.hooks[0] as HookCallback;
    expect(
      await post(
        {
          ...base,
          hook_event_name: 'PostToolUse',
          tool_name: 'Bash',
          tool_input: { command: 'git commit -m x' },
          tool_response: { stdout: '[main abc] x', stderr: '' },
          tool_use_id: 't9',
        },
        't9',
        { signal },
      ),
    ).toEqual({});
    const hooks = shellHintHooks('/Users/me', { hooks: async () => ({ path: '.husky/_', from: null }) });
    const withProblem = hooks.PostToolUse![0]!.hooks[0] as HookCallback;
    expect(
      await withProblem(
        {
          ...base,
          hook_event_name: 'PostToolUse',
          tool_name: 'Bash',
          tool_input: { command: 'git commit -m x' },
          tool_response: { stdout: '[main abc] x', stderr: '' },
          tool_use_id: 't10',
        },
        't10',
        { signal },
      ),
    ).toMatchObject({ hookSpecificOutput: { additionalContext: expect.stringContaining('.husky/_') } });
  });
});
