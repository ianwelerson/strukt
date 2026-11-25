/**
 * The Claude provider against the real Agent SDK, with a scripted stand-in for the `claude`
 * program (fixtures/fake-claude.mjs) as its executable. This checks the SDK's own transport
 * (the stream-json frames, control requests, approvals, exits), which the mocked `query()`
 * tests skip. No network, no keys, no tokens.
 */
import type { AgentEvent, AgentSession, ToolPermit } from '@strukt/providers';
import { collectUntil } from '@strukt/providers/contract';
import { afterEach, describe, expect, it } from 'vitest';
import { askedTool, assistant, delta, FAKE_KEY as KEY, fakeClaude, init, MODEL, result } from './fake-claude';

const sessions: AgentSession[] = [];
const disposers: (() => void)[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close().catch(() => {})));
  for (const d of disposers.splice(0)) d();
});

/** A session on the fake `claude`, following `scenario`. */
function start(
  scenario: Record<string, unknown>,
  opts: { resume?: string; toolPermit?: ToolPermit; baseEnv?: Record<string, string> } = {},
) {
  const fake = fakeClaude(scenario, opts.baseEnv ? { baseEnv: opts.baseEnv } : {});
  disposers.push(fake.dispose);
  const session = fake.provider.startSession({
    cwd: fake.cwd,
    model: MODEL,
    ...(opts.resume ? { resume: opts.resume } : {}),
    ...(opts.toolPermit ? { toolPermit: opts.toolPermit } : {}),
  });
  sessions.push(session);
  return { session, events: session.events[Symbol.asyncIterator](), report: fake.report };
}

const isResult = (e: AgentEvent) => e.type === 'result';
const isEnd = (e: AgentEvent) => e.type === 'result' || e.type === 'error';

describe('the Claude provider against a scripted claude program', () => {
  it('runs a happy turn: session, streamed text, the answer and a result with usage', async () => {
    const { session, events, report } = start({
      steps: [
        { await: 'user' },
        { emit: init },
        { emit: [delta('Hel'), delta('lo')] },
        { emit: assistant([{ type: 'text', text: 'Hello' }]) },
        { emit: result() },
      ],
    });
    session.send({ text: 'Say hello' });
    const seen = await collectUntil(events, isEnd, 15_000);
    expect(seen.find((e) => e.type === 'session')).toMatchObject({ sessionId: 'fake-session' });
    expect(
      seen
        .filter((e) => e.type === 'delta')
        .map((e) => (e as { text: string }).text)
        .join(''),
    ).toBe('Hello');
    expect(seen.at(-1)).toMatchObject({ type: 'result', ok: true, reason: 'done' });
    const r = report();
    expect(r.frames.some((f) => f.type === 'control_request' && f.request?.subtype === 'initialize')).toBe(
      true,
    );
    expect(r.frames.find((f) => f.type === 'user')).toMatchObject({
      message: { role: 'user', content: expect.stringContaining('Say hello') },
    });
    // The key reaches the program in its env, never in its arguments.
    expect(r.env.ANTHROPIC_API_KEY).toBe('<set>');
    expect(r.argv.join(' ')).not.toContain(KEY);
  });
});

describe('scenarios that go wrong, against a scripted claude program', () => {
  it('asks the permit before a tool runs, and sends back its allow or its message', async () => {
    const asked: string[] = [];
    let allow = true;
    const toolPermit: ToolPermit = {
      check: () => ({ decision: 'ask', reason: 'It deletes files.' }),
      approve: async (call) => {
        asked.push(`${call.tool} ${JSON.stringify(call.input)}`);
        return allow ? { allow: true } : { allow: false, message: 'Keep the build folder.' };
      },
      ask: async () => null,
    };
    const tool = askedTool;
    const { session, events, report } = start(
      {
        steps: [
          { await: 'user' },
          { emit: init },
          ...tool('tu1'),
          {
            emit: {
              type: 'user',
              parent_tool_use_id: null,
              message: {
                role: 'user',
                content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'removed' }],
              },
            },
          },
          { emit: result() },
          { await: 'user' },
          ...tool('tu2'),
          { emit: result() },
        ],
      },
      { toolPermit },
    );
    session.send({ text: 'Clean up' });
    const first = await collectUntil(events, isEnd, 15_000);
    expect(first.filter((e) => e.type === 'tool_use')).toHaveLength(1);
    expect(first.find((e) => e.type === 'tool_result')).toMatchObject({ toolUseId: 'tu1', ok: true });
    allow = false;
    session.send({ text: 'Again' });
    await collectUntil(events, isEnd, 15_000);
    expect(asked).toEqual(['Bash {"command":"rm -rf build"}', 'Bash {"command":"rm -rf build"}']);
    const answers = report()
      .frames.filter((f) => f.type === 'control_response')
      .map((f) => (f.response as { response?: { behavior?: string; message?: string } }).response);
    expect(answers).toEqual([
      expect.objectContaining({ behavior: 'allow', updatedInput: { command: 'rm -rf build' } }),
      expect.objectContaining({ behavior: 'deny', message: 'Keep the build folder.' }),
    ]);
  });

  it('resumes a session by id', async () => {
    const { session, events, report } = start(
      {
        sessionId: 'old-session',
        steps: [
          { await: 'user' },
          { emit: init },
          { emit: assistant([{ type: 'text', text: 'Back.' }]) },
          { emit: result() },
        ],
      },
      { resume: 'old-session' },
    );
    session.send({ text: 'Go on' });
    const seen = await collectUntil(events, isEnd, 15_000);
    expect(seen.at(-1)).toMatchObject({ type: 'result', ok: true });
    // `--resume=<id>`, or `--resume <id>` from older SDKs.
    const argv = report().argv.join(' ');
    expect(argv).toMatch(/--resume[= ]old-session\b/);
    expect(await session.sessionId).toBe('old-session');
  });

  it('says plainly when the session to resume is gone', async () => {
    const { session, events } = start(
      {
        steps: [{ stderr: 'No conversation found with session ID: gone-session' }, { exit: 1 }],
      },
      { resume: 'gone-session' },
    );
    session.send({ text: 'Go on' });
    const seen = await collectUntil(events, isEnd, 15_000);
    expect(seen.at(-1)).toMatchObject({
      type: 'error',
      message: expect.stringMatching(/conversation is gone from Claude/),
    });
  });

  it('waits for a used-up limit only when no extra usage carries on', async () => {
    const limit = (more: Record<string, unknown>) => ({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1_800_000_000, ...more },
    });
    const { session, events } = start({
      steps: [
        { await: 'user' },
        { emit: init },
        { emit: limit({ overageStatus: 'allowed', isUsingOverage: true }) },
        { emit: assistant([{ type: 'text', text: 'Still going on extra usage.' }]) },
        { emit: result() },
        { await: 'user' },
        { emit: limit({ overageStatus: 'rejected', overageDisabledReason: 'out_of_credits' }) },
        { emit: result({ is_error: true, result: "You've hit your limit" }) },
      ],
    });
    session.send({ text: 'Work' });
    const first = await collectUntil(events, isEnd, 15_000);
    expect(first.some((e) => e.type === 'usage_limit')).toBe(false);
    expect(first.find((e) => e.type === 'rate_limit')).toMatchObject({ limit: '5-hour limit' });
    expect(first.at(-1)).toMatchObject({ type: 'result', ok: true });
    session.send({ text: 'More' });
    const second = await collectUntil(events, isEnd, 15_000);
    expect(second.find((e) => e.type === 'usage_limit')).toMatchObject({
      limit: '5-hour limit',
      resetsAt: 1_800_000_000_000,
    });
  });

  it('reads a 429 or 529 inside a "success" result as a limit or an overload', async () => {
    const { session, events } = start({
      steps: [
        { await: 'user' },
        { emit: init },
        {
          emit: result({
            is_error: true,
            api_error_status: 429,
            terminal_reason: 'api_error',
            result: 'API Error: 429 rate limited',
          }),
        },
        { await: 'user' },
        {
          emit: result({
            is_error: true,
            api_error_status: 529,
            terminal_reason: 'api_error',
            result: 'API Error: 529 Overloaded',
          }),
        },
        { await: 'user' },
        {
          emit: result({ is_error: true, terminal_reason: 'prompt_too_long', result: 'Prompt is too long' }),
        },
      ],
    });
    session.send({ text: 'One' });
    const first = await collectUntil(events, isResult, 15_000);
    expect(first.find((e) => e.type === 'usage_limit')).toMatchObject({ limit: 'rate limit' });
    expect(first.at(-1)).toMatchObject({ type: 'result', ok: false });
    session.send({ text: 'Two' });
    const second = await collectUntil(events, isResult, 15_000);
    expect(second.find((e) => e.type === 'error')).toMatchObject({ code: 'overloaded' });
    session.send({ text: 'Three' });
    const third = await collectUntil(events, isResult, 15_000);
    expect(third.find((e) => e.type === 'error')).toMatchObject({
      code: 'invalid_request',
      message: expect.stringMatching(/context is full/),
    });
  });

  it('says to sign in again when the login has expired', async () => {
    const { session, events } = start({
      steps: [
        { await: 'user' },
        { emit: init },
        {
          emit: assistant([{ type: 'text', text: 'Not logged in · Please run /login' }], {
            error: 'authentication_failed',
          }),
        },
        {
          emit: result({
            is_error: true,
            terminal_reason: 'api_error',
            result: 'Not logged in · Please run /login',
          }),
        },
      ],
    });
    session.send({ text: 'Hi' });
    const seen = await collectUntil(events, isResult, 15_000);
    expect(seen.find((e) => e.type === 'error')).toMatchObject({ code: 'auth' });
    expect(seen.at(-1)).toMatchObject({ type: 'result', ok: false });
  });

  it('reports a crash mid-turn once, with what the program printed', async () => {
    const { session, events, report } = start({
      steps: [
        { await: 'user' },
        { emit: init },
        { emit: delta('Work') },
        { stderr: 'FATAL: out of memory' },
        { exit: 137 },
      ],
    });
    session.send({ text: 'Go' });
    const seen = await collectUntil(events, isEnd, 15_000);
    expect(seen.filter((e) => e.type === 'error')).toHaveLength(1);
    expect(seen.at(-1)).toMatchObject({ type: 'error' });
    expect(report().exit).toBe(137);
  });
});
