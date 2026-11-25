/**
 * Pace work by memory off (ADR 0038): a space's turn waits for a work slot, held messages go in
 * line order (priority spaces first), Send now goes past the slots, and the priority flag persists.
 */
import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeProvider, type FakeProvider } from '@strukt/providers/testing';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type Core } from '../src';

let tmp: string;
let database: Database;
let core: Core;
let fake: FakeProvider;
let projectId: string;
/** Spaces the fake governor lets through; everything else waits. */
let open: Set<string>;
let checks: { spaceId: string; take: boolean }[];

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
  core.memory.useSlots((spaceId, take) => {
    checks.push({ spaceId, take });
    return open.has(spaceId) ? null : { place: 1, waiting: 1 };
  });
  projectId = core.projects.create({ repoPath: tmp, name: 'web' }).id;
}
const space = (title: string) =>
  core.spaces.create({ projectId, title, branch: title, base: 'main', worktreePath: tmp }).id;
const received = () => [...fake.sessions.values()].flatMap((s) => s.received.map((m) => m.text));

beforeEach(async () => {
  open = new Set();
  checks = [];
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-slots-'));
});
afterEach(async () => {
  await core?.shutdown();
  database?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('waiting for a work slot', () => {
  it('holds your message with its place in line and sends it once a slot is free', async () => {
    setup();
    const id = space('sixth');
    const sent = await core.ai.runtime.send(id, { text: 'Build the page', fromYou: true });
    expect(sent.waiting).not.toBeNull();
    expect(core.ai.timeline({ spaceId: id }).live.hold).toEqual({ reason: 'slot', place: 1, waiting: 1 });
    expect(core.ai.runtime.slotWaiters()).toEqual([{ spaceId: id, since: sent.waiting!.at }]);
    // The panel only looks: it never takes a slot.
    expect(checks.filter((c) => c.take)).toEqual([{ spaceId: id, take: true }]);
    await core.ai.runtime.releaseHeld();
    expect(fake.started).toHaveLength(0);
    open.add(id);
    await core.ai.runtime.releaseHeld();
    await waitFor(() => received().includes('Build the page'));
    expect(core.ai.runtime.slotWaiters()).toEqual([]);
  });

  it('shows no slot hold while nothing waits', () => {
    setup();
    const id = space('idle');
    expect(core.ai.timeline({ spaceId: id }).live.hold).toBeNull();
    expect(checks.every((c) => !c.take)).toBe(true);
  });

  it('Send now goes past the slots this once', async () => {
    setup();
    const id = space('urgent');
    const sent = await core.ai.runtime.send(id, { text: 'Fix it now', fromYou: true });
    core.ai.runtime.sendNow(id, sent.waiting!.id);
    await waitFor(() => received().includes('Fix it now'));
  });

  it('lets held work go priority spaces first, then the longest waiting', async () => {
    setup();
    const plain = space('plain');
    const prio = space('prio');
    await core.ai.runtime.send(plain, { text: 'plain work', fromYou: true });
    await new Promise((r) => setTimeout(r, 5));
    await core.ai.runtime.send(prio, { text: 'priority work', fromYou: true });
    core.spaces.setPriority({ spaceId: prio, priority: true });
    expect(core.ai.runtime.slotWaiters().map((w) => w.spaceId)).toEqual([prio, plain]);
    open.add(plain).add(prio);
    checks = [];
    await core.ai.runtime.releaseHeld();
    expect(checks.filter((c) => c.take).map((c) => c.spaceId)).toEqual([prio, plain]);
  });
});

describe('the priority flag', () => {
  it('persists per space, records an event and leaves the list order alone', () => {
    setup();
    const a = space('a');
    const before = core.spaces.get(a);
    expect(before.priority).toBe(false);
    expect(core.spaces.setPriority({ spaceId: a, priority: true }).priority).toBe(true);
    expect(core.spaces.get(a)).toMatchObject({ priority: true, updatedAt: before.updatedAt });
    expect(core.spaces.list().find((x) => x.id === a)?.priority).toBe(true);
    // Setting it again changes nothing and records nothing new.
    core.spaces.setPriority({ spaceId: a, priority: true });
    const events = database.events.list({ subjectId: a }).filter((e) => e.type === 'space.priority_changed');
    expect(events.map((e) => e.data.priority)).toEqual([true]);
    expect(core.spaces.setPriority({ spaceId: a, priority: false }).priority).toBe(false);
    expect(() => core.spaces.setPriority({ spaceId: 'spc_nope', priority: true })).toThrow(/No space/);
  });
});
