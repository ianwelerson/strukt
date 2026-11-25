import { ProviderRegistry } from '@strukt/providers';
import { createFakeProvider } from '@strukt/providers/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { errorCodeOf } from './index';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let d: TestDaemon;
let folder: string;
let spaceId: string;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'strukt-api-ai-'));
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    createFakeProvider(),
  );
  d = await startTestDaemon({ ai: { registry, runtime: { idleCloseMs: 0 } } });
  const project = d.core.projects.create({ repoPath: folder, name: 'web' });
  spaceId = d.core.spaces.create({
    projectId: project.id,
    title: 'Price',
    branch: 'b',
    base: 'main',
    worktreePath: folder,
  }).id;
});
afterEach(async () => {
  await d.close();
  rmSync(folder, { recursive: true, force: true });
});

async function untilIdle(api: ReturnType<TestDaemon['client']>['api']) {
  for (let i = 0; i < 200; i++) {
    const t = await api.ai.timeline.query({ spaceId });
    if (t.live.status === 'idle' && t.entries.length) return t;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('never went idle');
}

describe('ai procedures', () => {
  it('sends a message, streams the timeline and reports usage', async () => {
    const { api } = d.client();
    expect((await api.ai.models.query({ spaceId })).models.map((m) => m.id)).toEqual([
      'fake-large',
      'fake-small',
    ]);
    expect(await api.ai.send.mutate({ spaceId, text: 'hello' })).toEqual({ waiting: null });
    const t = await untilIdle(api);
    expect(t.entries.map((e) => e.kind)).toEqual(['user', 'tool_use', 'tool_result', 'assistant']);
    const more = await api.ai.timeline.query({ spaceId, afterSeq: t.lastSeq });
    expect(more.entries).toEqual([]);
    expect(more.lastSeq).toBe(t.lastSeq);
    const usage = await api.ai.usage.query({ spaceId });
    expect(usage.turns).toHaveLength(1);
    expect(usage.totalUsd).toBeGreaterThan(0);
  });

  it('stops a turn, switches the model and the main view', async () => {
    const { api } = d.client();
    await api.ai.send.mutate({ spaceId, text: 'go [slow]' });
    expect(await api.ai.stop.mutate({ spaceId })).toEqual({ stopped: true });
    await untilIdle(api);
    await api.ai.setModel.mutate({ spaceId, model: 'fake-small' });
    expect((await api.ai.timeline.query({ spaceId })).live.model).toBe('fake-small');
    expect((await api.spaces.setMode.mutate({ spaceId, mode: 'ai' })).mode).toBe('ai');
  });

  it('reports plain errors for bad input', async () => {
    const { api } = d.client();
    const err = await api.ai.setModel.mutate({ spaceId, model: 'nope' }).catch((e: unknown) => e);
    expect(errorCodeOf(err)).toBe('INVALID_INPUT');
    const gone = await api.ai.cancelWaiting.mutate({ spaceId, waitingId: 'x' }).catch((e: unknown) => e);
    expect(errorCodeOf(gone)).toBe('NOT_FOUND');
    const changes = await api.ai.changes.query({ spaceId }).catch((e: unknown) => e);
    // The folder is not a git repo, so git refuses; the panel shows the error.
    expect(changes).toBeInstanceOf(Error);
  });

  it('runs chapters: handover, a new chapter, asking and search', async () => {
    const { api } = d.client();
    await api.ai.send.mutate({ spaceId, text: 'yearly rounding' });
    await untilIdle(api);
    const draft = await api.chapters.draftHandover.mutate({ spaceId });
    expect(draft.source).toBe('local');
    const [first] = await api.chapters.list.query({ spaceId });
    const next = await api.chapters.start.mutate({ spaceId, title: 'Next', handover: draft.handover });
    expect(next.seq).toBe(2);
    const ask = await api.chapters.ask.mutate({ chapterId: first!.id, question: 'What did you do?' });
    expect(ask.status).toBe('running');
    let asks = await api.chapters.asks.query({ chapterId: first!.id });
    for (let i = 0; i < 100 && asks[0]?.status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 10));
      asks = await api.chapters.asks.query({ chapterId: first!.id });
    }
    expect(asks[0]).toMatchObject({ status: 'done', question: 'What did you do?' });
    expect((await api.chapters.search.query({ text: 'rounding' }))[0]).toMatchObject({ seq: 1 });
  });
});
