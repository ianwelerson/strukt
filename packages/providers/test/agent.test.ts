import { describe, expect, it } from 'vitest';
import { collectUntil, describeAgentProviderContract, describeSmallModelContract } from '../src/contract';
import {
  addUsage,
  AsyncQueue,
  costOf,
  envSecrets,
  memorySecrets,
  ProviderRegistry,
  type AgentEvent,
} from '../src/index';
import { createFakeProvider, createFakeSmallModel, createLatch, type FakeScript } from '../src/testing';

const fakeSetup = () => ({ provider: createFakeProvider(), cwd: '/tmp' });
describeAgentProviderContract('FakeProvider', fakeSetup, {
  quick: 'hello',
  slow: 'work on it [slow]',
  scenarios: {
    approval: { setup: fakeSetup, message: 'run: rm -rf build' },
    limit: { setup: fakeSetup, message: 'work [limit]' },
  },
});

const isResult = (e: AgentEvent) => e.type === 'result';

describeSmallModelContract('FakeSmallModel', () => ({ provider: createFakeSmallModel(() => 'ready') }));

describe('FakeProvider', () => {
  it('folds a Send now message into the running turn and holds a normal one for the next', async () => {
    const requirement = createLatch();
    const script: FakeScript = async function* ({ message, folded }) {
      if (message.text === 'first') await requirement.wait;
      yield { type: 'text', text: `${message.text}${folded.length ? ` + ${folded[0]!.text}` : ''}` };
    };
    const provider = createFakeProvider({ script });
    const session = provider.startSession({ cwd: '/tmp', model: 'fake-large' });
    const events = session.events[Symbol.asyncIterator]();
    session.send({ text: 'first' });
    await collectUntil(events, (e) => e.type === 'session');
    session.send({ text: 'now', now: true });
    session.send({ text: 'later' });
    requirement.open();
    const first = await collectUntil(events, isResult);
    expect(first.find((e) => e.type === 'text')).toEqual({ type: 'text', text: 'first + now' });
    const second = await collectUntil(events, isResult);
    expect(second.find((e) => e.type === 'text')).toEqual({ type: 'text', text: 'later' });
    await session.close();
  });

  it('keeps a fork apart from the session it came from', async () => {
    const provider = createFakeProvider();
    const live = provider.startSession({ cwd: '/tmp', model: 'fake-large' });
    const events = live.events[Symbol.asyncIterator]();
    live.send({ text: 'build the thing' });
    await collectUntil(events, isResult);
    const liveId = await live.sessionId;
    const before = structuredClone(provider.sessions.get(liveId)!.history);

    const fork = provider.startSession({
      cwd: '/tmp',
      model: 'fake-large',
      resume: liveId,
      fork: true,
      readOnly: true,
    });
    const forkEvents = fork.events[Symbol.asyncIterator]();
    fork.send({ text: 'what did you build?' });
    await collectUntil(forkEvents, isResult);
    const forkRecord = provider.sessions.get(await fork.sessionId)!;
    expect(forkRecord.forkedFrom).toBe(liveId);
    expect(forkRecord.readOnly).toBe(true);
    expect(forkRecord.history.length).toBeGreaterThan(before.length);
    expect(provider.sessions.get(liveId)!.history).toEqual(before);
    await Promise.all([live.close(), fork.close()]);
  });

  it('compacts the context on request', async () => {
    const provider = createFakeProvider();
    const session = provider.startSession({ cwd: '/tmp', model: 'fake-large' });
    const events = session.events[Symbol.asyncIterator]();
    session.send({ text: 'x'.repeat(4000) });
    await collectUntil(events, isResult);
    const before = await session.contextUsage();
    await session.compact();
    const [compact] = await collectUntil(events, (e) => e.type === 'compact');
    expect(compact).toMatchObject({ type: 'compact', trigger: 'manual', before: before.used });
    expect((await session.contextUsage()).used).toBeLessThan(before.used);
    await session.close();
  });

  it('fails to resume a session it never saw', () => {
    const provider = createFakeProvider();
    const session = provider.startSession({ cwd: '/tmp', model: 'fake-large', resume: 'nope' });
    expect(() => session.send({ text: 'hi' })).toThrow(/No saved session/);
  });
});

describe('usage and cost', () => {
  it('adds usage per model and prices it', () => {
    const a = { m: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 } };
    const b = {
      m: { input: 500, output: 50, cacheRead: 2000, cacheWrite: 10 },
      n: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    };
    const total = addUsage(a, b);
    expect(total.m).toEqual({ input: 1500, output: 150, cacheRead: 2000, cacheWrite: 10 });
    const cost = costOf(total, { m: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } });
    expect(cost).toBeCloseTo((1500 * 4 + 150 * 20 + 2000 * 0.2 + 10 * 5) / 1e6, 10);
  });
});

describe('ProviderRegistry', () => {
  it('registers providers by kind, uses the first as the default and can switch', () => {
    const registry = new ProviderRegistry();
    const a = createFakeProvider({ id: 'a' });
    const b = createFakeProvider({ id: 'b' });
    registry
      .register({ kind: 'agent', id: 'a', displayName: 'A', auth: 'none', tested: true }, a)
      .register({ kind: 'agent', id: 'b', displayName: 'B', auth: 'none', tested: false }, b);
    expect(registry.get('agent')).toBe(a);
    expect(registry.get('agent', 'b')).toBe(b);
    registry.setDefault('agent', 'b');
    expect(registry.get('agent')).toBe(b);
    expect(registry.list('agent').map((m) => m.id)).toEqual(['a', 'b']);
    expect(registry.find('small_model')).toBeUndefined();
    expect(() => registry.get('small_model')).toThrow(/No small_model provider/);
  });

  it('refuses a duplicate or mismatched provider', () => {
    const registry = new ProviderRegistry();
    const a = createFakeProvider({ id: 'a' });
    registry.register({ kind: 'agent', id: 'a', displayName: 'A', auth: 'none', tested: true }, a);
    expect(() =>
      registry.register({ kind: 'agent', id: 'a', displayName: 'A', auth: 'none', tested: true }, a),
    ).toThrow(/already set up/);
    expect(() =>
      registry.register({ kind: 'agent', id: 'x', displayName: 'X', auth: 'none', tested: true }, a),
    ).toThrow(/does not match/);
  });

  it('holds small models next to agents', async () => {
    const registry = new ProviderRegistry();
    const small = createFakeSmallModel(() => 'ok');
    registry.register(
      { kind: 'small_model', id: small.id, displayName: 'S', auth: 'none', tested: true },
      small,
    );
    expect((await registry.get('small_model').complete({ system: 's', prompt: 'p' })).text).toBe('ok');
  });
});

describe('secrets', () => {
  it('reads from memory or the environment and treats blank as missing', async () => {
    expect(await memorySecrets({ k: 'v' }).get('k')).toBe('v');
    const env = envSecrets({ ANTHROPIC_API_KEY: 'sk-test' });
    expect(await env.get('anthropic.apiKey')).toBe('sk-test');
    expect(await envSecrets({ ANTHROPIC_API_KEY: '  ' }).get('anthropic.apiKey')).toBeUndefined();
    expect(await env.get('other')).toBeUndefined();
  });
});

describe('AsyncQueue', () => {
  it('delivers pushed values in order and finishes after end', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    setTimeout(() => {
      q.push(2);
      q.end();
      q.push(3);
    }, 5);
    const out: number[] = [];
    for await (const n of q) out.push(n);
    expect(out).toEqual([1, 2]);
  });
});
