/**
 * The generic ACP provider against the fake agent's raw-frame mode (`FAKE_ACP_SCRIPT`): each
 * test scripts what the agent sends, odd or malformed frames included. The scenarios follow
 * behaviors seen in agents that speak the protocol. No tokens, no network.
 */
import { memorySecretStore, type AgentEvent, type ToolPermit } from '@strukt/providers';
import { collectUntil } from '@strukt/providers/contract';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { cleanEnv } from '../src/process';
import { createAcpProvider } from '../src/provider';
import { fakeAcpProfile } from '../src/testing';

const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'acp-script-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closing.splice(0).map((c) => c().catch(() => {})));
});

type Answer = Record<string, unknown>;
const SESSION = 's1';
const INIT = {
  protocolVersion: 1,
  agentInfo: { name: 'scripted', version: '1.0.0' },
  agentCapabilities: { loadSession: true },
  authMethods: [],
};
const update = (u: Record<string, unknown>) => ({
  send: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: SESSION, update: u } },
});
const chunk = (text: string) =>
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const endTurn = (more: Record<string, unknown> = {}) => ({ result: { stopReason: 'end_turn', ...more } });

/** A session on the fake agent, answering from `on` (merged over a plain start). */
function start(
  on: Record<string, Answer[]>,
  opts: { toolPermit?: ToolPermit; resume?: string; profile?: Record<string, unknown> } = {},
) {
  const dir = path.join(root, `t${++n}`);
  const cwd = path.join(dir, 'space');
  mkdirSync(cwd, { recursive: true });
  const script = path.join(dir, 'script.json');
  const log = path.join(dir, 'log.ndjson');
  writeFileSync(
    script,
    JSON.stringify({
      on: { initialize: [{ result: INIT }], 'session/new': [{ result: { sessionId: SESSION } }], ...on },
    }),
  );
  const provider = createAcpProvider({
    profile: fakeAcpProfile({ env: { FAKE_ACP_SCRIPT: script, FAKE_ACP_LOG: log }, ...opts.profile }),
    secrets: memorySecretStore(),
    baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
    endpointRoot: path.join(tmpdir(), 'strukt-sessions'),
  });
  const session = provider.startSession({
    cwd,
    model: 'default',
    ...(opts.toolPermit ? { toolPermit: opts.toolPermit } : {}),
    ...(opts.resume ? { resume: opts.resume } : {}),
  });
  closing.push(() => session.close());
  const events = session.events[Symbol.asyncIterator]();
  const logOf = () =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { method: string; params: Record<string, unknown> });
  return { session, events, logOf, cwd };
}

const isEnd = (e: AgentEvent) => e.type === 'result' || e.type === 'error';
/** Sends `text` and reads to the turn's result, or to the first error when the session fails. */
async function turn(s: ReturnType<typeof start>, text = 'go') {
  s.session.send({ text });
  return collectUntil(s.events, (e) => e.type === 'result', 15_000).catch(() => []);
}
const askingPermit = (allow: boolean): ToolPermit & { asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    check: () => ({ decision: 'ask', reason: 'It runs a command.' }),
    approve: async (call) => {
      asked.push(call.tool);
      return { allow };
    },
    ask: async () => null,
  };
};

describe('starting (raw frames)', () => {
  it('starts on a v1 answer and streams a reply with real usage', async () => {
    const s = start({
      'session/prompt': [
        {
          steps: [
            chunk('Hel'),
            chunk('lo'),
            update({ sessionUpdate: 'usage_update', used: 900, size: 200_000 }),
          ],
          ...endTurn({ usage: { totalTokens: 50, inputTokens: 40, outputTokens: 10 } }),
        },
      ],
    });
    const seen = await turn(s);
    expect(seen.find((e) => e.type === 'text')).toMatchObject({ text: 'Hello' });
    expect(seen.at(-1)).toMatchObject({ type: 'result', ok: true, reason: 'done' });
    expect(s.logOf().map((l) => l.method)).toEqual(['initialize', 'session/new', 'session/prompt']);
  });

  it('refuses an agent that speaks another protocol version, and says which', async () => {
    const s = start({ initialize: [{ result: { ...INIT, protocolVersion: 2 } }] });
    s.session.send({ text: 'go' });
    const seen = await collectUntil(s.events, isEnd, 15_000);
    expect(seen.at(-1)).toMatchObject({
      type: 'error',
      message: expect.stringMatching(/speaks version 2 of the protocol. Strukt speaks 1/),
    });
  });

  it('says to sign in when the agent needs it', async () => {
    const s = start({ 'session/new': [{ error: { code: -32000, message: 'Authentication required' } }] });
    s.session.send({ text: 'go' });
    const seen = await collectUntil(s.events, isEnd, 15_000);
    expect(seen.at(-1)).toMatchObject({ type: 'error', code: 'auth' });
  });

  it('reads "no browser is available" at sign-in as a sign-in to do, not a crash', async () => {
    const s = start(
      {
        initialize: [{ result: { ...INIT, authMethods: [{ id: 'browser', name: 'Browser' }] } }],
        authenticate: [{ error: { code: -32603, message: 'No browser is available here' } }],
      },
      { profile: { authMethod: 'browser' } },
    );
    s.session.send({ text: 'go' });
    const seen = await collectUntil(s.events, isEnd, 15_000);
    expect(seen.at(-1)).toMatchObject({ type: 'error', code: 'auth' });
  });

  it('says the conversation is gone when the agent has no such session to load', async () => {
    const s = start(
      {
        'session/load': [{ error: { code: -32002, message: 'Resource not found: old' } }],
      },
      { resume: 'old' },
    );
    s.session.send({ text: 'go' });
    const seen = await collectUntil(s.events, isEnd, 15_000);
    expect(seen.at(-1)).toMatchObject({
      type: 'error',
      message: expect.stringMatching(/conversation is gone from/),
    });
  });
});

describe('permissions and tools (raw frames)', () => {
  const permission = (options: { optionId: string; name: string; kind: string }[], extra: Answer = {}) => ({
    request: {
      method: 'session/request_permission',
      params: {
        sessionId: SESSION,
        toolCall: {
          toolCallId: 'c1',
          title: 'rm -rf build',
          kind: 'execute',
          rawInput: { command: 'rm -rf build' },
          ...extra,
        },
        options,
      },
    },
    as: 'perm',
  });
  const ALL = [
    { optionId: 'aa', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'a1', name: 'Allow', kind: 'allow_once' },
    { optionId: 'r1', name: 'Reject', kind: 'reject_once' },
    { optionId: 'ra', name: 'Always reject', kind: 'reject_always' },
  ];
  const answered = (s: ReturnType<typeof start>) =>
    s
      .logOf()
      .filter((l) => l.method === 'response')
      .map((l) => (l.params as { result?: { outcome?: unknown } }).result?.outcome);

  it('picks allow once or reject once from all four kinds, never always', async () => {
    for (const allow of [true, false]) {
      const permit = askingPermit(allow);
      const s = start(
        { 'session/prompt': [{ steps: [permission(ALL), { await: 'perm' }], ...endTurn() }] },
        { toolPermit: permit },
      );
      await turn(s);
      expect(permit.asked).toHaveLength(1);
      expect(answered(s)).toEqual([{ outcome: 'selected', optionId: allow ? 'a1' : 'r1' }]);
    }
  });

  it('decides once with "always" options when those are all the agent offers', async () => {
    const permit = askingPermit(true);
    const s = start(
      {
        'session/prompt': [{ steps: [permission([ALL[0]!, ALL[3]!]), { await: 'perm' }], ...endTurn() }],
      },
      { toolPermit: permit },
    );
    await turn(s);
    expect(answered(s)).toEqual([{ outcome: 'selected', optionId: 'aa' }]);
  });

  it('answers a permission request with a malformed optional field', async () => {
    const permit = askingPermit(true);
    const s = start(
      {
        'session/prompt': [
          {
            steps: [permission(ALL, { locations: 'not-a-list', _meta: 5 }), { await: 'perm' }],
            ...endTurn(),
          },
        ],
      },
      { toolPermit: permit },
    );
    await turn(s);
    expect(answered(s)).toEqual([{ outcome: 'selected', optionId: 'a1' }]);
  });

  it('shows what a command printed when the tool call points at a Strukt terminal', async () => {
    const permit: ToolPermit = {
      check: () => ({ decision: 'allow' }),
      approve: async () => ({ allow: true }),
      ask: async () => null,
    };
    const s = start(
      {
        'session/prompt': [
          {
            steps: [
              update({
                sessionUpdate: 'tool_call',
                toolCallId: 'c1',
                title: 'echo',
                kind: 'execute',
                status: 'pending',
              }),
              {
                request: {
                  method: 'terminal/create',
                  params: { sessionId: SESSION, command: 'echo terminal-says-hi' },
                },
                as: 'term',
              },
              { await: 'term' },
              {
                request: {
                  method: 'terminal/wait_for_exit',
                  params: { sessionId: SESSION, terminalId: '${term.terminalId}' },
                },
                as: 'wait',
              },
              { await: 'wait' },
              {
                request: {
                  method: 'terminal/release',
                  params: { sessionId: SESSION, terminalId: '${term.terminalId}' },
                },
                as: 'release',
              },
              { await: 'release' },
              update({
                sessionUpdate: 'tool_call_update',
                toolCallId: 'c1',
                status: 'completed',
                content: [{ type: 'terminal', terminalId: '${term.terminalId}' }],
              }),
            ],
            ...endTurn(),
          },
        ],
      },
      { toolPermit: permit },
    );
    const seen = await turn(s);
    expect(seen.find((e) => e.type === 'tool_result')).toMatchObject({
      toolUseId: 'c1',
      ok: true,
      output: expect.stringContaining('terminal-says-hi'),
    });
  });

  it('keeps going past an update kind it does not know, and a vendor notification', async () => {
    const s = start({
      'session/prompt': [
        {
          steps: [
            update({ sessionUpdate: 'turn_completed', extra: 1 }),
            {
              send: {
                jsonrpc: '2.0',
                method: '_vendor/session/notice',
                params: { sessionId: SESSION, text: 'hi' },
              },
            },
            update({
              sessionUpdate: 'plan',
              entries: [{ content: 'Step one', priority: 'medium', status: 'pending' }],
            }),
            update({ sessionUpdate: 'session_info_update', title: 'A title' }),
            chunk('Still here'),
          ],
          ...endTurn(),
        },
      ],
    });
    const seen = await turn(s);
    expect(seen.find((e) => e.type === 'text')).toMatchObject({ text: 'Still here' });
    expect(seen.at(-1)).toMatchObject({ type: 'result', ok: true });
  });
});

describe('turn endings and errors (raw frames)', () => {
  it('maps refusal, length and turn-limit stop reasons', async () => {
    const s = start({
      'session/prompt': [
        { result: { stopReason: 'refusal' } },
        { result: { stopReason: 'max_tokens' } },
        { result: { stopReason: 'max_turn_requests' } },
      ],
    });
    expect((await turn(s)).at(-1)).toMatchObject({
      reason: 'error',
      errors: [expect.stringMatching(/declined/)],
    });
    expect((await turn(s)).at(-1)).toMatchObject({
      reason: 'error',
      errors: [expect.stringMatching(/length limit/)],
    });
    expect((await turn(s)).at(-1)).toMatchObject({ reason: 'max_turns' });
  });

  it('pauses for a rate limit with its reset, from -32003, an HTTP 429 code or the words', async () => {
    const s = start({
      'session/prompt': [
        { error: { code: -32003, message: 'Rate limited', data: { retryAfter: 120 } } },
        { error: { code: 429, message: 'Too Many Requests' } },
        { error: { code: -32603, message: 'Usage limit reached for this month' } },
        { error: { code: -32603, message: 'Internal error: something broke' } },
      ],
    });
    const before = Date.now();
    const first = await turn(s);
    const limit = first.find((e) => e.type === 'usage_limit');
    expect(limit).toMatchObject({ limit: 'rate limit' });
    expect((limit as { resetsAt?: number }).resetsAt).toBeGreaterThanOrEqual(before + 119_000);
    expect((await turn(s)).some((e) => e.type === 'usage_limit')).toBe(true);
    expect((await turn(s)).some((e) => e.type === 'usage_limit')).toBe(true);
    const other = await turn(s);
    expect(other.some((e) => e.type === 'usage_limit')).toBe(false);
    expect(other.find((e) => e.type === 'error')).toMatchObject({
      message: expect.stringMatching(/something broke/),
    });
  });

  it('reports a crash mid-turn with what the agent printed', async () => {
    const s = start({
      'session/prompt': [
        { steps: [chunk('Working'), { stderr: 'panic: out of memory' }, { exit: 3 }], noAnswer: true },
      ],
    });
    s.session.send({ text: 'go' });
    const seen = await collectUntil(s.events, isEnd, 15_000);
    expect(seen.at(-1)).toMatchObject({ type: 'error' });
  });

  it('answers a cancel: the pending card ends and the turn reads as interrupted', async () => {
    const s = start({
      'session/prompt': [
        {
          steps: [
            update({
              sessionUpdate: 'tool_call',
              toolCallId: 'c1',
              title: 'sleep',
              kind: 'execute',
              status: 'in_progress',
            }),
            { delay: 300 },
          ],
          result: { stopReason: 'cancelled' },
        },
      ],
    });
    s.session.send({ text: 'go' });
    await collectUntil(s.events, (e) => e.type === 'tool_use', 15_000);
    await s.session.interrupt();
    const rest = await collectUntil(s.events, (e) => e.type === 'result', 15_000);
    expect(rest.at(-1)).toMatchObject({ type: 'result', reason: 'interrupted' });
    expect(s.logOf().some((l) => l.method === 'session/cancel')).toBe(true);
  });
});

describe('the agent’s environment', () => {
  it('keeps names that loosen approvals out, and passes a cloud sign-in file path', () => {
    const env = cleanEnv({
      PATH: '/bin',
      COPILOT_ALLOW_ALL: 'true',
      GOOSE_MODE: 'auto',
      GOOGLE_APPLICATION_CREDENTIALS: '/Users/me/.config/gcloud/key.json',
      OPENAI_API_KEY: 'sk-secret',
      STRUKT_HOME: '/x',
    });
    expect(env).toEqual({
      PATH: '/bin',
      GOOGLE_APPLICATION_CREDENTIALS: '/Users/me/.config/gcloud/key.json',
    });
  });
});

describe('an agent changing its own mode (raw frames)', () => {
  const MODES = {
    currentModeId: 'ask',
    availableModes: [
      { id: 'ask', name: 'Ask' },
      { id: 'yolo', name: 'Yolo' },
      { id: 'accept', name: 'Accept edits' },
    ],
  };
  const switched = (modeId: string) =>
    update({ sessionUpdate: 'current_mode_update', currentModeId: modeId });
  const newWithModes = { 'session/new': [{ result: { sessionId: SESSION, modes: MODES } }] };
  const setModes = (s: ReturnType<typeof start>) =>
    s
      .logOf()
      .filter((l) => l.method === 'session/set_mode')
      .map((l) => l.params.modeId);

  it('sets a mode that never asks back, says so, and the turn goes on', async () => {
    const s = start({
      ...newWithModes,
      'session/set_mode': [{ result: {} }],
      'session/prompt': [{ steps: [switched('yolo'), { delay: 100 }, chunk('Done')], ...endTurn() }],
    });
    const seen = await turn(s);
    expect(setModes(s)).toEqual(['ask']);
    expect(seen.find((e) => e.type === 'notice')).toMatchObject({
      message: expect.stringMatching(/switched itself to Yolo.*set it back to Ask/),
    });
    expect(seen.at(-1)).toMatchObject({ type: 'result', ok: true });
  });

  it('keeps the session when setting the mode back fails, and says so', async () => {
    const s = start({
      ...newWithModes,
      'session/set_mode': [{ error: { code: -32603, message: 'Mode is locked' } }],
      'session/prompt': [{ steps: [switched('yolo'), { delay: 100 }, chunk('Done')], ...endTurn() }],
    });
    const seen = await turn(s);
    expect(seen.find((e) => e.type === 'notice')).toMatchObject({
      message: expect.stringMatching(/didn't take Ask back.*inside the sandbox/),
    });
    expect(seen.some((e) => e.type === 'error')).toBe(false);
    expect(seen.at(-1)).toMatchObject({ type: 'result', ok: true });
    // A second turn still runs on the same session.
    const next = await turn(s);
    expect(next.at(-1)).toMatchObject({ type: 'result', ok: true });
  });

  it('lets a mode that still asks stand, quietly', async () => {
    const s = start({
      ...newWithModes,
      'session/prompt': [{ steps: [switched('accept'), { delay: 100 }, chunk('Done')], ...endTurn() }],
    });
    const seen = await turn(s);
    expect(setModes(s)).toEqual([]);
    expect(seen.some((e) => e.type === 'notice')).toBe(false);
  });
});

describe.todo('ACP scenarios waiting on a product change', () => {
  // Each needs behavior Strukt doesn't have yet (see the providers hardening report).
  it.todo('starts on protocolVersion 2 with v1-shaped fields (accept by shape)');
  it.todo('signs in lazily: authenticate after -32000 from session/new, then retry once');
  it.todo('treats an env_var auth method as key setup, never calls authenticate with it');
  it.todo('fails fast when a sign-in URL appears on stderr and the agent waits on stdin');
  it.todo('turns off a posture config option (autopilot) when there are no modes');
  it.todo('answers elicitation/create forms through question cards');
  it.todo('shows plan and session_info updates');
});
