/**
 * The governor's layers the core acts on: (2) tool thread limits, (3) sub-agents, (6) agents holding
 * wait instead of asking and (7) Ask tabs and review chats.
 */
import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeProvider, type FakeProvider } from '@strukt/providers/testing';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  chatHold,
  createCore,
  subagentLimit,
  toolThreadEnv,
  toolThreadNote,
  type Core,
  type MemoryLevel,
} from '../src';

let tmp: string;
let database: Database;
let core: Core;
let fake: FakeProvider;
let spaceId: string;
let level: MemoryLevel = 'ok';

async function waitFor<T>(fn: () => T | undefined | false, ms = 3000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function setup() {
  database = openDatabase({ file: ':memory:' });
  fake = createFakeProvider();
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    fake,
  );
  core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } } });
  core.memory.use(() => level);
  const projectId = core.projects.create({ repoPath: tmp, name: 'web' }).id;
  spaceId = core.spaces.create({
    projectId,
    title: 'Limits',
    branch: 'b',
    base: 'main',
    worktreePath: tmp,
  }).id;
}
const idle = () => waitFor(() => core.ai.timeline({ spaceId }).live.status === 'idle');
const received = () => [...fake.sessions.values()].flatMap((s) => s.received.map((m) => m.text));

beforeEach(async () => {
  level = 'ok';
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-memory-'));
});
afterEach(async () => {
  await core?.shutdown();
  database?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('the rules per level', () => {
  it('limits tool threads only when memory is short', () => {
    expect(toolThreadEnv('ok')).toEqual({});
    expect(toolThreadEnv('tight')).toMatchObject({ STRUKT_TOOL_THREADS: '2', MAKEFLAGS: '-j2' });
    expect(toolThreadEnv('critical').JEST_MAX_WORKERS).toBe('1');
    expect(toolThreadNote('ok')).toBeUndefined();
    expect(toolThreadNote('tight')).toMatch(/at most 2 workers.*one sub-agent at a time/);
    expect(toolThreadNote('critical')).toMatch(/sub-agents are off/);
  });

  it('allows one sub-agent when tight and none from critical', () => {
    expect(subagentLimit('ok', 5)).toBeNull();
    expect(subagentLimit('tight', 0)).toBeNull();
    expect(subagentLimit('tight', 1)).toMatch(/only one sub-agent/);
    expect(subagentLimit('critical', 0)).toMatch(/sub-agents are off/);
  });

  it('sends chats with a warning, holds them for Send anyway, and refuses at emergency', () => {
    expect(chatHold('ok')).toEqual({ send: true });
    expect(chatHold('tight')).toMatchObject({ send: true, warning: expect.stringMatching(/tight/) });
    expect(chatHold('critical')).toMatchObject({ send: false });
    expect(chatHold('critical', true)).toMatchObject({ send: true });
    expect(() => chatHold('emergency', true)).toThrow(/emergency/);
  });
});

describe('in the runtime', () => {
  it('puts thread limits in new sessions and a note in turns while memory is short', async () => {
    setup();
    level = 'tight';
    await core.ai.send({ spaceId, text: 'Run the tests' });
    await idle();
    expect(fake.started[0]!.env).toMatchObject({ STRUKT_TOOL_THREADS: '2', STRUKT_SPACE_ID: spaceId });
    expect(received()[0]).toMatch(/^Strukt: memory on this Mac is tight[\s\S]*\n\nRun the tests$/);
    level = 'ok';
    await core.ai.send({ spaceId, text: 'Again' });
    await idle();
    expect(received()[1]).toBe('Again');
  });

  it('refuses a second sub-agent when tight and any at critical', async () => {
    setup();
    await core.ai.send({ spaceId, text: 'hello' });
    await idle();
    const requirement = fake.started[0]!.toolPermit!;
    level = 'tight';
    expect(requirement.check({ tool: 'Task', input: {}, id: 't1' })).toMatchObject({ decision: 'allow' });
    expect(requirement.check({ tool: 'Agent', input: {}, id: 't2' })).toMatchObject({ decision: 'deny' });
    expect(requirement.check({ tool: 'Read', input: {}, id: 'r1' })).toMatchObject({ decision: 'allow' });
    level = 'critical';
    expect(requirement.check({ tool: 'Task', input: {}, id: 't3' })).toMatchObject({
      decision: 'deny',
      reason: expect.stringMatching(/off for now/),
    });
  });

  it("holds Strukt's own steps at critical, sends yours, and lets them go when memory recovers", async () => {
    setup();
    level = 'critical';
    // A workflow step (Strukt's) waits…
    const step = await core.ai.runtime.send(spaceId, { text: 'Strukt: carry on with the tests.' });
    expect(step.waiting).not.toBeNull();
    expect(core.ai.timeline({ spaceId }).live.hold).toEqual({ reason: 'memory', level: 'critical' });
    await core.ai.runtime.releaseHeld();
    expect(fake.started).toHaveLength(0);
    // …and Send now sends it anyway.
    level = 'emergency';
    core.ai.runtime.sendNow(spaceId, step.waiting!.id);
    await waitFor(() => received().length === 1);
    await idle();
    // Your own message always goes.
    level = 'critical';
    await core.ai.send({ spaceId, text: 'Mine' });
    await waitFor(() => received().at(-1)?.endsWith('Mine'));
    await idle();
    // Another step waits, then goes once memory is back.
    await core.ai.runtime.send(spaceId, { text: 'Strukt: next step.' });
    expect(core.ai.timeline({ spaceId }).live.waiting).toHaveLength(1);
    level = 'tight';
    expect(core.ai.timeline({ spaceId }).live.hold).toBeNull();
    await core.ai.runtime.releaseHeld();
    await waitFor(() => received().at(-1)?.endsWith('Strukt: next step.'));
  });

  it('holds Ask tabs at critical until you send anyway', async () => {
    setup();
    await core.ai.send({ spaceId, text: 'hello' });
    await idle();
    const tab = core.ai.askTabs.open({ spaceId });
    level = 'tight';
    expect(core.ai.askTabs.ask({ tabId: tab.id, text: 'Why?' }).warning).toMatch(/tight/);
    await waitFor(() => !core.ai.askTabs.list({ spaceId })[0]!.busy);
    level = 'critical';
    const held = core.ai.askTabs.ask({ tabId: tab.id, text: 'And?' });
    expect(held).toMatchObject({ ask: null, held: expect.stringMatching(/critical/) });
    expect(core.ai.askTabs.ask({ tabId: tab.id, text: 'And?', anyway: true }).ask).not.toBeNull();
    await waitFor(() => !core.ai.askTabs.list({ spaceId })[0]!.busy);
    level = 'emergency';
    expect(() => core.ai.askTabs.ask({ tabId: tab.id, text: 'More?', anyway: true })).toThrow(/emergency/);
  });
});
