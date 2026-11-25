import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry } from '@strukt/providers';
import {
  createFakeProvider,
  createFakeSmallModel,
  type FakeProvider,
  type FakeSmallModel,
} from '@strukt/providers/testing';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, LAST_MESSAGES_HEADING, NOTES_HEADING, TODOS_HEADING, type Core } from '../src';

let tmp: string;
let database: Database;
let core: Core;
let fake: FakeProvider;
let small: FakeSmallModel;
let spaceId: string;

async function waitFor<T>(fn: () => T | undefined | false, ms = 3000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function setup(withSmall = true) {
  database = openDatabase({ file: ':memory:' });
  fake = createFakeProvider();
  small = createFakeSmallModel(() => '## Decisions\n- Keep PriceTag\n## Still to do\n- Rounding');
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    fake,
  );
  if (withSmall)
    registry.register(
      { kind: 'small_model', id: small.id, displayName: 'S', auth: 'none', tested: true },
      small,
    );
  core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } } });
  const project = core.projects.create({ repoPath: tmp, name: 'web' });
  spaceId = core.spaces.create({
    projectId: project.id,
    title: 'Yearly price',
    branch: 'b',
    base: 'main',
    worktreePath: tmp,
  }).id;
}

const idle = () => waitFor(() => core.ai.timeline({ spaceId }).live.status === 'idle');
async function turn(text: string) {
  await core.ai.runtime.send(spaceId, { text });
  await idle();
}

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-chapters-'));
});
afterEach(async () => {
  await core?.shutdown();
  database?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('chapters', () => {
  it('starts chapter 1 with the first message and keeps one open chapter per space', async () => {
    setup();
    expect(core.ai.listChapters(spaceId)).toEqual([]);
    await turn('hello');
    const list = core.ai.listChapters(spaceId);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ seq: 1, status: 'open', title: 'Yearly price', turns: 1 });
  });

  it('drafts a handover with the small model from the transcript', async () => {
    setup();
    await turn('Show the per-month price');
    const draft = await core.ai.chapters.draftHandover({ spaceId });
    expect(draft).toEqual({
      handover: '## Decisions\n- Keep PriceTag\n## Still to do\n- Rounding',
      source: 'ai',
    });
    const request = small.requests[0]!;
    expect(request.system).toMatch(/handover/);
    expect(request.prompt).toContain('You: Show the per-month price');
    expect(request.prompt).toContain('Agent: Done: Show the per-month price.');
    expect(request.prompt).toContain('(Read README.md)');
  });

  it('falls back to a handover from the transcript without a small model', async () => {
    setup(false);
    await turn('Fix rounding');
    const draft = await core.ai.chapters.draftHandover({ spaceId });
    expect(draft.source).toBe('local');
    expect(draft.handover).toContain('- Last request: Fix rounding');
    await expect(createCore(database).ai.chapters.draftHandover({ spaceId: 'nope' })).rejects.toThrow(
      /No space/,
    );
  });

  it('starts a new chapter from the handover with low context, and continues correctly', async () => {
    setup();
    // Fill chapter 1's context past the suggestion threshold.
    await turn(`Read all of this: ${'x'.repeat(600_000)}`);
    const before = core.ai.timeline({ spaceId }).live;
    expect(before.context.percent).toBeGreaterThanOrEqual(70);
    expect(before.suggestNewChapter).toBe(true);
    const chapter1 = core.ai.store.openChapter(spaceId)!;

    const next = await core.ai.chapters.start({
      spaceId,
      title: 'Review fixes',
      handover: '- Keep PriceTag\n- Rounding is next',
    });
    expect(next).toMatchObject({
      seq: 2,
      title: 'Review fixes',
      status: 'open',
      handover: '- Keep PriceTag\n- Rounding is next',
    });
    expect(core.ai.store.chapter(chapter1.id)).toMatchObject({
      status: 'closed',
      summary: '- Keep PriceTag\n- Rounding is next',
    });
    expect(fake.sessions.get(chapter1.agentSessionId!)!.closed).toBe(true);

    await turn('Carry on with rounding');
    const t = core.ai.timeline({ spaceId });
    expect(t.chapter).toMatchObject({ seq: 2 });
    expect(t.live.context.percent).toBeLessThan(10);
    expect(t.live.suggestNewChapter).toBe(false);
    // A fresh session (no resume) that was given the handover.
    const started = fake.started.at(-1)!;
    expect(started.resume).toBeUndefined();
    expect(started.instructions).toContain('Rounding is next');
    expect(t.entries.map((e) => e.text)).toEqual([
      'Chapter 2 started from a handover.',
      'Carry on with rounding',
      'Read README.md',
      '# README',
      'Done: Carry on with rounding.',
    ]);
    // Chapter 1 stays readable in full.
    expect(core.ai.timeline({ spaceId, chapterId: chapter1.id }).entries.length).toBeGreaterThan(0);
  });

  it('carries the last messages word for word when asked', async () => {
    setup();
    await turn('first');
    await turn('second');
    const next = await core.ai.chapters.start({ spaceId, handover: '- state', carryLastMessages: true });
    expect(next.title).toBe('Chapter 2');
    expect(next.handover).toContain(LAST_MESSAGES_HEADING);
    expect(next.handover).toContain('You: second');
    expect(next.handover).toContain('Agent: Done: second.');
  });

  it('carries space notes and open to-dos into the new chapter, unless you leave them out', async () => {
    setup();
    await turn('first');
    await mkdir(path.join(tmp, '.strukt'), { recursive: true });
    await writeFile(path.join(tmp, '.strukt', 'brief.md'), '- Add the toggle');
    await writeFile(path.join(tmp, '.strukt', 'decisions.md'), '- Yearly by default');
    core.inbox.add({ kind: 'todo', spaceId, title: 'Check rounding', blocking: false });
    const next = await core.ai.chapters.start({ spaceId, handover: '- state' });
    expect(next.handover).toContain(NOTES_HEADING);
    expect(next.handover!.indexOf('brief.md')).toBeLessThan(next.handover!.indexOf('decisions.md'));
    expect(next.handover).toContain('Yearly by default');
    expect(next.handover).toContain(`${TODOS_HEADING}\n- To-do: Check rounding`);
    await turn('second');
    const bare = await core.ai.chapters.start({
      spaceId,
      handover: '- bare',
      carryNotes: false,
      carryTodos: false,
    });
    expect(bare.handover).toBe('- bare');
  });

  it('refuses a new chapter while a turn runs', async () => {
    setup();
    await core.ai.runtime.send(spaceId, { text: 'long [slow]' });
    await expect(core.ai.chapters.start({ spaceId, handover: 'x' })).rejects.toThrow(/A turn is running/);
    await core.ai.runtime.interrupt(spaceId);
  });

  it('answers questions about chapter 1 from a read-only fork, never touching the live session', async () => {
    setup();
    await turn('Build the yearly toggle');
    const chapter1 = core.ai.store.openChapter(spaceId)!;
    await core.ai.chapters.start({ spaceId, handover: '- toggle built' });
    await turn('Now the tests');
    const live = core.ai.store.openChapter(spaceId)!;
    const liveRecord = fake.sessions.get(live.agentSessionId!)!;
    const oldRecord = fake.sessions.get(chapter1.agentSessionId!)!;
    const snapshot = structuredClone({
      live: liveRecord.history,
      old: oldRecord.history,
      liveIn: liveRecord.received.length,
      oldIn: oldRecord.received.length,
    });
    const startedBefore = fake.started.length;

    const ask = core.ai.chapters.ask({ chapterId: chapter1.id, question: 'Why the toggle?' });
    expect(ask.status).toBe('running');
    const [done] = await waitFor(() => {
      const asks = core.ai.chapters.asks({ chapterId: chapter1.id });
      return asks[0]?.status === 'done' && asks;
    });
    expect(done!.answer).toBe('Done: Why the toggle?.');
    expect(done!.sessionId).not.toBe(chapter1.agentSessionId);

    const fork = fake.started[startedBefore]!;
    expect(fork).toMatchObject({ resume: chapter1.agentSessionId, fork: true, readOnly: true });
    expect(fake.sessions.get(done!.sessionId!)!.forkedFrom).toBe(chapter1.agentSessionId);
    expect({
      live: liveRecord.history,
      old: oldRecord.history,
      liveIn: liveRecord.received.length,
      oldIn: oldRecord.received.length,
    }).toEqual(snapshot);
    expect(core.ai.timeline({ spaceId }).entries.some((e) => e.text.includes('Why the toggle'))).toBe(false);
    expect(core.ai.store.openChapter(spaceId)!.id).toBe(live.id);
  });

  it('refuses to ask a chapter that never had a session', async () => {
    setup();
    const chapter = await core.ai.chapters.start({ spaceId, handover: 'x' });
    expect(() => core.ai.chapters.ask({ chapterId: chapter.id, question: 'q' })).toThrow(
      /never had a conversation/,
    );
  });

  it('finds what was said across chapters', async () => {
    setup();
    await turn('Make the rounding banker style');
    await core.ai.chapters.start({ spaceId, title: 'Next', handover: 'x' });
    await turn('Polish the toggle');
    const hits = core.ai.chapters.search({ text: 'rounding', spaceId });
    expect(hits.map((h) => h.seq)).toEqual([1, 1]);
    expect(hits[0]!.snippet).toMatch(/\[rounding\]/i);
    expect(core.ai.chapters.search({ text: 'toggle' }).map((h) => h.title)).toEqual(['Next', 'Next']);
  });
});
