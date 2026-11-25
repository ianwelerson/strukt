/**
 * The agent is told its approval level (ADR 0058): the session starts with the level's note, and
 * the next turn after a change carries the new one.
 */
import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeProvider, type FakeProvider } from '@strukt/providers/testing';
import { AUTONOMY_AGENT_NOTE, autonomyChangedNote } from '@strukt/shared';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type Core } from '../src';

let tmp: string;
let database: Database;
let core: Core;
let fake: FakeProvider;

async function waitFor<T>(fn: () => T | undefined | false, ms = 3000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function setup(autonomy?: 'light' | 'medium' | 'full') {
  database = openDatabase({ file: ':memory:' });
  fake = createFakeProvider();
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    fake,
  );
  core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } } });
  core.settings.set({ key: 'ai.provider', value: 'fake' });
  const project = core.projects.create({ repoPath: tmp, name: 'web' });
  return core.spaces.create({
    projectId: project.id,
    title: 'Yearly price',
    branch: 'b',
    base: 'main',
    worktreePath: tmp,
    ...(autonomy ? { autonomy } : {}),
  });
}

const say = async (spaceId: string, text: string) => {
  await core.ai.runtime.send(spaceId, { text });
  return waitFor(() => core.ai.timeline({ spaceId }).live.status === 'idle');
};
/** What the agent got, message by message. */
const received = () => [...fake.sessions.values()].flatMap((s) => s.received.map((m) => m.text));

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-autonomy-note-'));
});
afterEach(async () => {
  await core?.shutdown();
  database?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('the agent knows its approval level', () => {
  it('starts with the space’s level, Ask for risky by default', async () => {
    const space = setup();
    await say(space.id, 'hello');
    const said = fake.started[0]!.instructions ?? '';
    expect(said).toContain(AUTONOMY_AGENT_NOTE.medium);
    expect(said).not.toContain(AUTONOMY_AGENT_NOTE.full);
    expect(said).toContain('opening a pull request');
    // Nothing changed, so the message goes as you wrote it.
    expect(received()).toEqual(['hello']);
  });

  it('carries a changed level with the next turn, once', async () => {
    const space = setup('light');
    await say(space.id, 'first');
    expect(fake.started[0]!.instructions).toContain(AUTONOMY_AGENT_NOTE.light);
    core.spaces.setAutonomy({ spaceId: space.id, autonomy: 'full' });
    await say(space.id, 'second');
    await say(space.id, 'third');
    expect(received()).toEqual(['first', `${autonomyChangedNote('full')}\n\nsecond`, 'third']);
    // The session kept going: the change didn't start a new one.
    expect(fake.started).toHaveLength(1);
  });

  it('says nothing when the level was set back before the next turn', async () => {
    const space = setup('medium');
    await say(space.id, 'first');
    core.spaces.setAutonomy({ spaceId: space.id, autonomy: 'full' });
    core.spaces.setAutonomy({ spaceId: space.id, autonomy: 'medium' });
    await say(space.id, 'second');
    expect(received()).toEqual(['first', 'second']);
  });
});
