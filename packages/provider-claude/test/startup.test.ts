import type { Options, Query } from '@anthropic-ai/claude-agent-sdk';
import { memorySecrets, type AgentEvent } from '@strukt/providers';
import { collectUntil } from '@strukt/providers/contract';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { createClaudeProvider, type QueryFn } from '../src/provider';
import { LineTail, startupFailure } from '../src/startup';

const secrets = memorySecrets({ 'anthropic.apiKey': 'sk-ant-api03-secretsecret' });
const isError = (e: AgentEvent) => e.type === 'error';

describe('startup errors', () => {
  it('turns known failures into plain words', () => {
    const cases: [string[], string, RegExp, string?][] = [
      [[], 'Claude Code native binary not found at /x/claude.', /couldn’t find Claude Code at \/x\/claude/],
      [['/bin/sh: exec: /x/claude: not found'], 'Claude Code process exited with code 127', /couldn’t find/],
      [['--dangerously-skip-permissions cannot be used with root/sudo privileges'], 'exited', /root user/],
      [['Invalid API key · Please run /login'], 'exited with code 1', /didn’t accept the sign-in/, 'auth'],
      [["error: unknown option '--thinking'"], 'exited with code 1', /claude update/, 'cli_version'],
      [['sandbox-exec: profile syntax error'], 'exited with code 65', /sandbox didn’t load/],
      [['spawn EACCES'], 'exited', /isn’t allowed to run/],
    ];
    for (const [tail, said, message, code] of cases) {
      const f = startupFailure(new Error(said), tail, '/x/claude');
      expect(f.message).toMatch(message);
      expect(f.code).toBe(code);
      expect(f.message).not.toContain(';');
    }
  });

  it('shows the last line Claude Code printed otherwise, with secrets taken out', () => {
    const f = startupFailure(new Error('Claude Code process exited with code 1'), [
      'starting',
      'Error: bad config near sk-ant-api03-secretsecret',
      '',
    ]);
    expect(f.message).toBe(
      'Claude Code stopped before it started. It said: Error: bad config near [redacted]',
    );
    expect(startupFailure(new Error('plain'), []).message).toBe('plain');
  });

  it('keeps only the end of a long stderr', () => {
    const tail = new LineTail(3);
    for (const l of ['a', 'b', 'c', 'd']) tail.push(l);
    expect(tail.lines).toEqual(['b', 'c', 'd']);
  });

  it('reports what Claude Code printed before failing to start, through Strukt’s spawn', async () => {
    const stderr: string[] = [];
    // Starts the process the session's spawn gives it, then fails the way the SDK does.
    const query: QueryFn = ({ options }: { options: Options }) => {
      const child = options.spawnClaudeCodeProcess!({
        command: '/bin/sh',
        args: ['-c', 'echo "error: unknown option \'--thinking\'" >&2; exit 1'],
        cwd: tmpdir(),
        env: { PATH: '/usr/bin:/bin' },
        signal: new AbortController().signal,
      });
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      return {
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            await exited;
            await new Promise((r) => setTimeout(r, 20));
            throw new Error('Claude Code process exited with code 1');
          },
        }),
        close() {},
      } as unknown as Query;
    };
    const session = createClaudeProvider({
      secrets,
      query,
      baseEnv: {},
      onStderr: (l) => stderr.push(l),
    }).startSession({ cwd: tmpdir(), model: 'claude-opus-5-5' });
    const events = session.events[Symbol.asyncIterator]();
    const seen = await collectUntil(events, isError);
    expect(seen.at(-1)).toEqual({
      type: 'error',
      message:
        'Your Claude CLI doesn’t take an option Strukt sends. Run claude update in Terminal, then send your message again.',
      code: 'cli_version',
    });
    expect(stderr).toEqual(["error: unknown option '--thinking'"]);
    await session.close();
  });

  it('says plainly that Claude Code is missing, with the real Agent SDK', async () => {
    const session = createClaudeProvider({
      secrets,
      baseEnv: { PATH: '/usr/bin:/bin' },
      executable: '/nonexistent/claude',
    }).startSession({ cwd: tmpdir(), model: 'claude-opus-5-5' });
    session.send({ text: 'hi' });
    const events = session.events[Symbol.asyncIterator]();
    const seen = await collectUntil(events, isError, 15_000);
    expect(seen.at(-1)).toMatchObject({
      type: 'error',
      message: expect.stringContaining('Strukt couldn’t find Claude Code at /nonexistent/claude'),
    });
    await session.close();
  }, 20_000);
});
