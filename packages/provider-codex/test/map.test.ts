/** Codex's items and reports as Strukt's events (D25.3, D25.8). */
import { describe, expect, it } from 'vitest';
import {
  accountWindows,
  diffOf,
  errorEvent,
  rateLimitEvents,
  resultOf,
  tokensOf,
  toolOf,
  usageSince,
  windowLabel,
} from '../src/map';
import { appServerArgs, versionAtLeast, versionOf } from '../src/profile';

describe('mapping Codex to Strukt', () => {
  it('reads a unified diff as hunks and line counts', () => {
    const d = diffOf(
      'a.ts',
      '--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,3 @@\n keep\n-old one\n+new one\n+added\n keep\n',
    );
    expect(d).toEqual({
      file: 'a.ts',
      hunks: [{ old: 'old one', new: 'new one\nadded' }],
      added: 2,
      removed: 1,
    });
  });

  it('names tools the way the guard knows them', () => {
    expect(
      toolOf({ type: 'commandExecution', id: 'c', command: 'ls', cwd: '/s', status: 'inProgress' }),
    ).toEqual({
      name: 'Bash',
      input: { command: 'ls', cwd: '/s' },
    });
    expect(
      toolOf({
        type: 'mcpToolCall',
        id: 'm',
        server: 'strukt',
        tool: 'ask_user',
        arguments: { q: 1 },
        status: 'inProgress',
      }),
    ).toEqual({ name: 'mcp__strukt__ask_user', input: { q: 1 } });
    expect(toolOf({ type: 'webSearch', id: 'w', query: 'vitest' })).toEqual({
      name: 'WebSearch',
      input: { query: 'vitest' },
    });
    expect(toolOf({ type: 'agentMessage', id: 'a', text: 'hi' })).toBeNull();
  });

  it('reports declined and failed calls as not ok', () => {
    expect(
      resultOf({ type: 'commandExecution', id: 'c', command: 'x', cwd: '/', status: 'declined' }),
    ).toEqual({
      ok: false,
      output: 'Not run: the command was declined.',
    });
    expect(
      resultOf({
        type: 'commandExecution',
        id: 'c',
        command: 'x',
        cwd: '/',
        status: 'failed',
        exitCode: 2,
        aggregatedOutput: 'nope',
      }),
    ).toEqual({ ok: false, output: 'nope\n[exit 2]' });
  });

  it('moves cached input out of input, and counts a turn as the increase in Codex’s total', () => {
    const t = tokensOf({
      totalTokens: 150,
      inputTokens: 100,
      cachedInputTokens: 30,
      outputTokens: 50,
      reasoningOutputTokens: 20,
    });
    expect(t).toEqual({ input: 70, output: 50, cacheRead: 30, cacheWrite: 0 });
    expect(usageSince(t, { input: 20, output: 10, cacheRead: 5, cacheWrite: 0 })).toEqual({
      input: 50,
      output: 40,
      cacheRead: 25,
      cacheWrite: 0,
    });
    // A total below the one before: Codex counted from zero again.
    expect(usageSince(t, { input: 900, output: 900, cacheRead: 0, cacheWrite: 0 })).toEqual(t);
  });

  it('names rate limit windows and turns them into events and account windows', () => {
    expect([
      windowLabel(300),
      windowLabel(10_080),
      windowLabel(1440),
      windowLabel(45),
      windowLabel(null),
    ]).toEqual(['5-hour limit', 'weekly limit', '1-day limit', '45-minute limit', 'rate limit']);
    const snapshot = {
      primary: { usedPercent: 50, windowDurationMins: 300, resetsAt: 1_900_000_000 },
      secondary: { usedPercent: 140, windowDurationMins: 10_080 },
    };
    expect(rateLimitEvents(snapshot)).toEqual([
      { type: 'rate_limit', limit: '5-hour limit', used: 0.5, resetsAt: 1_900_000_000_000 },
      { type: 'rate_limit', limit: 'weekly limit', used: 1 },
    ]);
    expect(accountWindows(snapshot).map((w) => w.key)).toEqual(['300m', '10080m']);
  });

  it('turns limits, sign-ins and full contexts into the right events', () => {
    const limits = { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1_900_000_000 } };
    expect(errorEvent({ message: 'x', codexErrorInfo: 'usageLimitExceeded' }, 'Codex', limits)).toMatchObject(
      {
        type: 'usage_limit',
        limit: 'usage limit',
        resetsAt: 1_900_000_000_000,
      },
    );
    expect(
      errorEvent({ message: 'x', codexErrorInfo: 'apiKeySpendLimitExceeded' }, 'Codex', null),
    ).toMatchObject({
      type: 'usage_limit',
      limit: 'spending limit',
    });
    expect(errorEvent({ message: 'x', codexErrorInfo: 'unauthorized' }, 'Codex', null)).toMatchObject({
      type: 'error',
      code: 'auth',
    });
    expect(
      errorEvent({ message: 'x', codexErrorInfo: 'contextWindowExceeded' }, 'Codex', null),
    ).toMatchObject({
      type: 'error',
      message: expect.stringContaining('context is full'),
    });
    expect(
      errorEvent(
        { message: 'gone', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 502 } } },
        'Codex',
        null,
      ),
    ).toEqual({ type: 'error', message: 'Codex: gone' });
  });

  it('reads the CLI version and keeps a key out of the arguments', () => {
    expect(versionOf('codex_cli_rs/0.173.2 (Mac OS 15.1; arm64)')).toBe('0.173.2');
    expect(versionOf(undefined)).toBeNull();
    expect(versionAtLeast('0.174.0', '0.173.0')).toBe(true);
    expect(versionAtLeast('0.172.9', '0.173.0')).toBe(false);
    expect(versionAtLeast('1.0.0', '0.173.0')).toBe(true);
    expect(appServerArgs(true)).toEqual([
      '-c',
      'cli_auth_credentials_store="ephemeral"',
      '-c',
      'check_for_update_on_startup=false',
      'app-server',
      '--listen',
      'stdio://',
    ]);
    expect(appServerArgs(false)).not.toContain('cli_auth_credentials_store="ephemeral"');
  });
});
