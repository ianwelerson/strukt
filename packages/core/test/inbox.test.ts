import { eq, openDatabase, spaces, type Database } from '@strukt/db';
import { ProviderRegistry, type AgentEvent, type PermitVerdict, type ToolCall } from '@strukt/providers';
import {
  createFakeProvider,
  createLatch,
  defaultFakeScript,
  type FakeScript,
} from '@strukt/providers/testing';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type Core, type InboxNotice } from '../src';

let tmp: string;
let database: Database;
let core: Core;
let notices: InboxNotice[];

async function waitFor<T>(fn: () => T | undefined | false, ms = 3000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function setup(opts: { script?: FakeScript; guard?: (call: ToolCall) => PermitVerdict } = {}) {
  database = openDatabase({ file: ':memory:' });
  notices = [];
  const fake = createFakeProvider(opts.script ? { script: opts.script } : {});
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    fake,
  );
  core = createCore(database, {
    ai: {
      registry,
      runtime: { idleCloseMs: 0, ...(opts.guard ? { sessionSetup: () => ({ guard: opts.guard }) } : {}) },
    },
    onInboxNotice: (n) => notices.push(n),
  });
  core.settings.set({ key: 'ai.provider', value: 'fake' });
  const project = core.projects.create({ repoPath: tmp, name: 'web' });
  const space = core.spaces.create({
    projectId: project.id,
    title: 'T',
    branch: 'b',
    base: 'main',
    worktreePath: tmp,
  });
  return { space, fake };
}

const idle = (spaceId: string) =>
  waitFor(() => core.ai.timeline({ spaceId }).live.status === 'idle' && core.ai.timeline({ spaceId }));
const settle = () => new Promise((r) => setTimeout(r, 200));

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-inbox-'));
});
afterEach(async () => {
  await core?.shutdown();
  database?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('Inbox', () => {
  it('holds two mid-turn questions and releases them together with one notification', async () => {
    const requirement = createLatch();
    const script: FakeScript = async function* (turn) {
      if (!turn.message.text.includes('plan')) return yield* defaultFakeScript(turn);
      yield {
        type: 'ask',
        id: 'q1',
        question: 'Where should counters live?',
        options: [{ label: 'Redis', description: 'Recommended. Already deployed.' }, { label: 'Postgres' }],
      } as AgentEvent;
      yield {
        type: 'ask',
        id: 'q2',
        question: 'Keep the old route?',
        options: [{ label: 'Yes' }, { label: 'No' }],
      } as AgentEvent;
      await requirement.wait;
      yield { type: 'text', text: 'Waiting on you.' } as AgentEvent;
    };
    const { space } = setup({ script });
    await core.ai.runtime.send(space.id, { text: 'plan it' });
    await waitFor(
      () => core.ai.timeline({ spaceId: space.id }).entries.filter((e) => e.kind === 'ask').length === 2,
    );
    await settle();
    // Held while the turn runs: nothing shown, nothing notified.
    expect(core.inbox.list()).toEqual([]);
    expect(core.inbox.needsYou()).toMatchObject({ spaces: 0, cards: 0 });
    expect(notices).toEqual([]);

    requirement.open();
    await idle(space.id);
    await settle();
    const cards = core.inbox.list();
    expect(cards.map((c) => c.title)).toEqual(['Where should counters live?', 'Keep the old route?']);
    expect(cards[0]).toMatchObject({ kind: 'question', recommended: 0, blocking: false });
    expect(notices).toEqual([{ spaceIds: [space.id], cards: 2 }]);
    expect(database.events.list({ types: ['inbox.notice'] })).toHaveLength(1);
    // One notification for the batch, naming the space.
    const sent = database.events.list({ types: ['notification.sent'] });
    expect(sent.map((e) => e.data)).toEqual([
      { title: '2 things need you', body: space.title, route: 'inbox', appShows: false },
    ]);
    // A count is how many spaces need you, not how many cards.
    expect(core.inbox.needsYou()).toEqual({ spaces: 1, cards: 2, bySpace: { [space.id]: 2 } });
    expect(core.ai.timeline({ spaceId: space.id }).cards).toHaveLength(2);
  });

  it('sends your answer to the session as your reply', async () => {
    const { space, fake } = setup();
    await core.ai.runtime.send(space.id, { text: 'ask me' });
    await idle(space.id);
    const [card] = await waitFor(() => core.inbox.list().length === 1 && core.inbox.list());
    core.inbox.answer({ cardId: card!.id, choice: 1 });
    await waitFor(() =>
      [...fake.sessions.values()].some((s) => s.received.some((m) => m.text.includes('The second way'))),
    );
    await idle(space.id);
    expect(core.inbox.list()).toEqual([]);
    expect(core.inbox.get(card!.id)).toMatchObject({ state: 'answered', answer: { choice: 1 } });
  });

  it('dismissing a question takes its recommendation', async () => {
    const { space } = setup();
    await core.ai.runtime.send(space.id, { text: 'ask' });
    await idle(space.id);
    const [card] = await waitFor(() => core.inbox.list().length === 1 && core.inbox.list());
    expect(core.inbox.dismiss({ cardId: card!.id })).toMatchObject({
      state: 'answered',
      answer: { choice: 0 },
    });
    expect(() => core.inbox.answer({ cardId: card!.id, choice: 0 })).toThrow(/already answered/);
  });

  it('decides routine questions for you in auto mode, never approvals', async () => {
    const { space } = setup({ guard: () => ({ decision: 'ask', reason: 'curl isn’t on the list.' }) });
    database.db.update(spaces).set({ decideMode: 'auto' }).where(eq(spaces.id, space.id)).run();
    await core.ai.runtime.send(space.id, { text: 'ask' });
    await idle(space.id);
    const all = core.inbox.forSpace(space.id);
    expect(all[0]).toMatchObject({ state: 'answered', autoDecided: true, answer: { choice: 0 } });
    expect(core.inbox.list()).toEqual([]);

    await core.ai.runtime.send(space.id, { text: 'run: curl https://example.com' });
    const approval = await waitFor(() => core.inbox.list().find((c) => c.kind === 'approval'));
    expect(approval).toMatchObject({ blocking: true, state: 'open' });
    core.inbox.answer({ cardId: approval.id, allow: false });
    await idle(space.id);
  });

  it('a correcting card replaces the earlier one', () => {
    const { space } = setup();
    const first = core.inbox.add({ kind: 'todo', spaceId: space.id, title: 'Log in to the CMS' });
    const fix = core.inbox.add({
      kind: 'todo',
      spaceId: space.id,
      title: 'Log in to the staging CMS',
      replaces: first.id,
    });
    expect(core.inbox.list().map((c) => c.id)).toEqual([fix.id]);
    expect(core.inbox.get(first.id).state).toBe('dismissed');
  });

  it('closes blocking cards left from a previous run', () => {
    const { space } = setup();
    const card = core.inbox.add({
      kind: 'approval',
      spaceId: space.id,
      title: 'Run this command?',
      blocking: true,
    });
    expect(core.inbox.closeOrphans()).toBe(1);
    expect(core.inbox.get(card.id).state).toBe('dismissed');
  });
});

describe('permission bridge', () => {
  const guard = (call: ToolCall): PermitVerdict => {
    const cmd = String(call.input.command ?? '');
    if (cmd.startsWith('git push')) return { decision: 'deny', reason: 'Pushes go through Strukt.' };
    if (cmd.startsWith('curl')) return { decision: 'ask', reason: 'curl isn’t on the list.' };
    return { decision: 'allow' };
  };
  const result = (spaceId: string) =>
    core.ai
      .timeline({ spaceId })
      .entries.filter((e) => e.kind === 'tool_result')
      .at(-1);

  it('runs allowed calls, refuses denied ones without asking', async () => {
    const { space } = setup({ guard });
    await core.ai.runtime.send(space.id, { text: 'run: git status' });
    await idle(space.id);
    expect(result(space.id)).toMatchObject({ text: 'ran', data: { ok: true } });
    await core.ai.runtime.send(space.id, { text: 'run: git push origin b' });
    await idle(space.id);
    expect(result(space.id)).toMatchObject({ text: 'Pushes go through Strukt.', data: { ok: false } });
    expect(core.inbox.list()).toEqual([]);
  });

  it('shows an approval card at once, with one notification, and waits for your answer', async () => {
    const { space } = setup({ guard });
    await core.ai.runtime.send(space.id, { text: 'run: curl https://example.com' });
    const card = await waitFor(() => core.inbox.list()[0]);
    expect(card).toMatchObject({
      kind: 'approval',
      title: 'Run this command?',
      body: 'curl isn’t on the list.',
      detail: 'curl https://example.com',
      blocking: true,
    });
    expect(core.ai.timeline({ spaceId: space.id }).live.status).toBe('working');
    await settle();
    expect(notices).toEqual([{ spaceIds: [space.id], cards: 1, blocking: true }]);
    core.inbox.answer({ cardId: card.id, allow: true });
    await idle(space.id);
    expect(result(space.id)).toMatchObject({ text: 'ran', data: { ok: true } });

    await core.ai.runtime.send(space.id, { text: 'run: curl https://example.com' });
    const second = await waitFor(() => core.inbox.list()[0]);
    core.inbox.answer({ cardId: second.id, allow: false, text: 'Use the fixture instead.' });
    await idle(space.id);
    expect(result(space.id)).toMatchObject({ text: 'Use the fixture instead.', data: { ok: false } });
  });

  it('Always allow saves the rule for the project, and the card offers it only when the guard does', async () => {
    const offering = (call: ToolCall): PermitVerdict => {
      const cmd = String(call.input.command ?? '');
      if (cmd.startsWith('curl')) return { decision: 'ask', reason: 'curl isn’t on the list.' };
      if (cmd.startsWith('pnpm install') && !core.alwaysAllow.list({ projectId: space.projectId }).length)
        return { decision: 'ask', reason: 'pnpm isn’t on the list.', alwaysAllow: 'pnpm install' };
      return { decision: 'allow' };
    };
    const { space } = setup({ guard: offering });
    await core.ai.runtime.send(space.id, { text: 'run: pnpm install --frozen-lockfile' });
    const card = await waitFor(() => core.inbox.list()[0]);
    expect(card).toMatchObject({ kind: 'approval', alwaysAllow: 'pnpm install' });
    core.inbox.answer({ cardId: card.id, allow: true, always: true });
    await idle(space.id);
    expect(result(space.id)).toMatchObject({ text: 'ran', data: { ok: true } });
    expect(core.alwaysAllow.list({ projectId: space.projectId })).toEqual(['pnpm install']);
    // App level only: never in a project's own settings, so never in its repo file.
    expect(() =>
      core.settings.set({
        key: 'policy.alwaysAllow',
        value: { [space.projectId]: ['curl'] },
        scope: { scope: 'project', id: space.projectId },
      }),
    ).toThrow(/whole app only/);

    await core.ai.runtime.send(space.id, { text: 'run: curl https://example.com' });
    const plain = await waitFor(() => core.inbox.list()[0]);
    expect(plain.alwaysAllow).toBeNull();
    expect(() => core.inbox.answer({ cardId: plain.id, allow: true, always: true })).toThrow(
      /nothing to allow for good/,
    );
    core.inbox.answer({ cardId: plain.id, allow: false });
    await idle(space.id);

    expect(core.alwaysAllow.remove({ projectId: space.projectId, rule: 'pnpm install' })).toEqual([]);
    expect(core.settings.get()['policy.alwaysAllow']).toEqual({});
  });
});
