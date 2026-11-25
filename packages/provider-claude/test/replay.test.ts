import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { memorySecrets, type AgentEvent } from '@strukt/providers';
import { collectUntil, describeAgentProviderContract } from '@strukt/providers/contract';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createClaudeProvider,
  createReplayRecorder,
  mapSdkMessage,
  messageKind,
  MESSAGE_KINDS,
  parseReplay,
  REPLAY_FILES,
  REPLAYS_DIR,
} from '../src/index';
import { createReplaySdk, replayFiles, replayTurns } from './replay-sdk';

const secrets = memorySecrets({ 'anthropic.apiKey': 'sk-ant-test-0000' });
const replays = replayFiles();
const provider = (messages: SDKMessage[]) =>
  createClaudeProvider({
    secrets,
    query: createReplaySdk(messages).query,
    baseEnv: {},
    listModels: async () => null,
  });

describe('replay fixtures (D22.2)', () => {
  it('has at least the sample, and every file is a complete stream', () => {
    expect(replays.map((r) => r.name)).toContain('sample-fake-sdk.ndjson');
    for (const r of replays) {
      expect(r.messages.length, r.name).toBeGreaterThan(0);
      expect(replayTurns(r.messages).turns.length, r.name).toBeGreaterThan(0);
    }
  });

  it.each(Object.entries(REPLAY_FILES))('%s release check: recorded once it has run (%s)', (_id, file) => {
    // Recorded by `pnpm release:services --only claude,claude-cli --record-replays` with the
    // owner's go. Until then only the sample replays.
    if (!existsSync(path.join(REPLAYS_DIR, file))) return;
    expect(replays.some((r) => r.name === file)).toBe(true);
  });

  for (const { name, messages } of replays) {
    describe(name, () => {
      it('has only message kinds Strukt maps or leaves out on purpose', () => {
        const unknown = [...new Set(messages.map(messageKind))].filter((k) => !(k in MESSAGE_KINDS));
        expect(unknown, `Decide these kinds in MESSAGE_KINDS (map.ts): ${unknown.join(', ')}`).toEqual([]);
      });

      it('maps every message, with text and a result with usage in each turn', () => {
        for (const turn of replayTurns(messages).turns) {
          const events = turn.flatMap((m) => mapSdkMessage(m));
          expect(events.some((e) => e.type === 'text' && e.text.length > 0)).toBe(true);
          const result = events.find((e) => e.type === 'result') as Extract<AgentEvent, { type: 'result' }>;
          expect(result).toBeDefined();
          expect(Object.keys(result.usage).length).toBeGreaterThan(0);
        }
      });

      it('keeps no secret, user folder or account in the file', () => {
        const text = readFileSync(path.join(REPLAYS_DIR, name), 'utf8');
        expect(text).not.toMatch(/sk-ant-(?!sample|test)[A-Za-z0-9_-]{6,}/);
        expect(text).not.toMatch(/(?<!\/replay)\/(Users|home)\//);
        expect(text).not.toMatch(/"(email|organization|accountUuid|account_uuid)"/);
        expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      });

      it('runs through a session as events, ending each turn where a rollback can continue', async () => {
        const session = provider(messages).startSession({ cwd: '/tmp/space', model: 'claude-haiku-5-5' });
        const events = session.events[Symbol.asyncIterator]();
        session.send({ text: 'replay' });
        const seen = await collectUntil(events, (e) => e.type === 'result');
        expect(seen[0]).toMatchObject({ type: 'session' });
        expect(seen.at(-1)).toMatchObject({ type: 'result', ok: true });
        const result = seen.at(-1) as Extract<AgentEvent, { type: 'result' }>;
        expect(result.resumeAt).toBeTruthy();
        await session.close();
      });
    });

    describeAgentProviderContract(
      `Claude (replay of ${name})`,
      () => ({ provider: provider(messages), cwd: '/tmp/space' }),
      {
        quick: 'hello',
        slow: 'work [slow]',
      },
    );
  }
});

describe('the replay recorder', () => {
  const home = '/Users/someone';
  const raw = [
    {
      type: 'system',
      subtype: 'init',
      session_id: '0b6c8d3e-1111-4222-8333-944455556666',
      uuid: 'a1a1a1a1-1111-4222-8333-944455556666',
      cwd: `${home}/code/space-1`,
      apiKeySource: 'ANTHROPIC_API_KEY',
      account: { email: 'someone@example.com', organization: 'Org', subscriptionType: 'max' },
    },
    {
      type: 'assistant',
      session_id: '0b6c8d3e-1111-4222-8333-944455556666',
      uuid: 'b2b2b2b2-1111-4222-8333-944455556666',
      parent_tool_use_id: null,
      message: {
        id: 'msg_01ABCDEFGHJKLMNOP',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_01ABCDEFGHJKLMNOP',
            name: 'Read',
            input: { file_path: `${home}/code/space-1/a.ts` },
          },
          {
            type: 'text',
            text: 'The key is sk-ant-api03-REALLOOKINGKEY_abcdefghij and the token tok-secret-123456.',
          },
        ],
      },
    },
    {
      type: 'user',
      session_id: '0b6c8d3e-1111-4222-8333-944455556666',
      uuid: 'c3c3c3c3-1111-4222-8333-944455556666',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_01ABCDEFGHJKLMNOP', content: 'ok' }],
      },
    },
  ] as unknown as SDKMessage[];

  it('takes out secrets, folders, account details and ids, keeping ids coherent', () => {
    const recorder = createReplayRecorder({
      secrets: ['tok-secret-123456'],
      paths: [{ path: `${home}/code/space-1`, as: '/replay/space' }],
    });
    for (const m of raw) recorder.tap(m);
    const text = recorder.ndjson();
    expect(recorder.size).toBe(3);
    expect(text).not.toContain('tok-secret-123456');
    expect(text).not.toContain('REALLOOKINGKEY');
    expect(text).not.toContain('someone');
    expect(text).not.toContain('Org');
    expect(text).not.toMatch(/msg_|toolu_01/);
    const [init, assistant, user] = parseReplay(text) as unknown as [
      { account: unknown },
      { message: { id: string; content: { id?: string; input?: unknown }[] } },
      { message: { content: { tool_use_id: string }[] } },
    ];
    expect(init).toMatchObject({ session_id: 'session-1', uuid: 'uuid-1', cwd: '/replay/space' });
    expect(init.account).toEqual({ subscriptionType: 'max' });
    expect(assistant).toMatchObject({ session_id: 'session-1', uuid: 'uuid-2' });
    expect(assistant.message.id).toBe('msg-1');
    expect(assistant.message.content[0]).toMatchObject({
      id: 'toolu-1',
      input: { file_path: '/replay/space/a.ts' },
    });
    expect(user.message.content[0]!.tool_use_id).toBe('toolu-1');
    // What the mapping needs is all still there.
    expect(
      parseReplay(text)
        .flatMap((m) => mapSdkMessage(m))
        .map((e) => e.type),
    ).toEqual(['session', 'tool_use', 'text', 'tool_result']);
  });

  it('takes out temp and home folders in project names, split chunks and the socket path', () => {
    const recorder = createReplayRecorder({ paths: [{ path: '/Users/someone', as: '/replay/home' }] });
    recorder.tap({
      type: 'system',
      memory: '/Users/someone/projects/-private-var-folders-sz-1-abc123-T-strukt-check-X-repo/memory/',
      named: '/x/-Users-someone-code-repo/',
      socket: '/tmp/cc-socks/80409.sock',
      event: { delta: { type: 'input_json_delta', partial_json: '/1-abc123/T/file"}' } },
    } as unknown as SDKMessage);
    const text = recorder.ndjson();
    expect(text).not.toMatch(/(?<!\/replay)\/(Users|home)\//);
    expect(text).not.toContain('/replay/replay');
    expect(text).not.toMatch(/var-folders|\/var\/folders|cc-socks|someone|abc123/);
    expect(text).toContain('/replay/home/projects/-replay-tmp-strukt-check-X-repo/memory/');
  });

  it('records every message a real session reads, through onSdkMessage', async () => {
    const recorder = createReplayRecorder();
    const [sample] = replays;
    const p = createClaudeProvider({
      secrets,
      query: createReplaySdk(sample!.messages).query,
      baseEnv: {},
      onSdkMessage: recorder.tap,
      listModels: async () => null,
    });
    const session = p.startSession({ cwd: '/tmp/space', model: 'claude-haiku-5-5' });
    session.send({ text: 'hello' });
    await collectUntil(session.events[Symbol.asyncIterator](), (e) => e.type === 'result');
    await session.close();
    expect(recorder.size).toBeGreaterThan(3);
    expect(parseReplay(recorder.ndjson()).map(messageKind)).toContain('result');
  });
});
