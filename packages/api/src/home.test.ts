import { createHome } from '@strukt/home';
import { ProviderRegistry, type AgentEvent } from '@strukt/providers';
import { createFakeProvider, type FakeScript } from '@strukt/providers/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listProcedures } from './index';
import { startTestDaemon, type TestDaemon } from './test-helpers';

/** Home on the fake agent: asks to add a brief through the router's own tool. */
const script: FakeScript = async function* ({ message, session }) {
  const project = /Projects: \S+ \[([^\]]+)\]/.exec(message.text)?.[1] ?? '';
  if (/queue it/.test(message.text)) {
    const tool = session.options.hostTools!.tools.find((t) => t.name === 'queue_addBrief')!;
    yield { type: 'tool_use', id: 't1', name: 'mcp__strukt__queue_addBrief', input: {} } as AgentEvent;
    const out = await tool.run({ title: 'Pricing toggle', projectId: project });
    yield { type: 'tool_result', toolUseId: 't1', ok: !out.isError, output: out.text } as AgentEvent;
  }
  yield { type: 'text', text: 'Asked you first.' };
};

let d: TestDaemon;
let folder: string;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'strukt-api-home-'));
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    createFakeProvider({ script }),
  );
  d = await startTestDaemon({ ai: { registry, runtime: { idleCloseMs: 0 } } }, (core, call) => ({
    home: createHome({
      database: core.database,
      core,
      procedures: () => listProcedures(),
      call,
      cwd: folder,
    }),
  }));
  d.core.settings.set({ key: 'ai.provider', value: 'fake' });
  d.core.projects.create({ repoPath: folder, name: 'web' });
});
afterEach(async () => {
  await d.close();
  rmSync(folder, { recursive: true, force: true });
});

describe('home procedures', () => {
  it('chats, shows a confirmation card and runs it through the router only after you confirm', async () => {
    const { api } = d.client();
    await api.home.send.mutate({ text: 'queue it' });
    let t = await api.home.timeline.query({});
    for (let i = 0; i < 200 && (t.running || !t.messages.some((m) => m.kind === 'assistant')); i++) {
      await new Promise((r) => setTimeout(r, 10));
      t = await api.home.timeline.query({});
    }
    expect(t.messages.map((m) => m.kind).sort()).toEqual(['action', 'assistant', 'tool', 'user']);
    const card = t.actions[0]!;
    expect(card).toMatchObject({
      kind: 'call',
      path: 'queue.addBrief',
      status: 'pending',
      title: 'Add a brief',
    });
    expect(d.core.queue.list({})).toEqual([]);
    expect((await api.home.needsYou.query()).home.map((c) => c.actionId)).toEqual([card.id]);

    const done = await api.home.confirm.mutate({ actionId: card.id });
    expect(done.status).toBe('done');
    expect(d.core.queue.list({}).map((q) => q.title)).toEqual(['Pricing toggle']);
  });

  it('keeps memory you add and edit from the panel', async () => {
    const { api } = d.client();
    const m = await api.home.remember.mutate({ group: 'projects', text: 'web: run checks per app.' });
    await api.home.editMemory.mutate({ memoryId: m.id, text: 'web: pnpm + turbo.' });
    expect((await api.home.memory.query()).map((x) => x.text)).toEqual(['web: pnpm + turbo.']);
    await api.home.forget.mutate({ memoryId: m.id });
    expect(await api.home.memory.query()).toEqual([]);
  });

  it('keeps a dashboard builder chat per dashboard, clears it, and forgets it with its dashboard', async () => {
    const { api } = d.client();
    const projectId = d.core.projects.list()[0]!.id;
    const wait = async (dashboardId?: string) => {
      const scope = { projectId, ...(dashboardId ? { dashboardId } : {}) };
      let t = await api.dashboardChat.timeline.query(scope);
      for (let i = 0; i < 200 && (t.running || !t.messages.some((m) => m.kind === 'assistant')); i++) {
        await new Promise((r) => setTimeout(r, 10));
        t = await api.dashboardChat.timeline.query(scope);
      }
      return t;
    };
    await api.dashboardChat.send.mutate({ projectId, dashboardId: 'deploys', text: 'add uptime' });
    expect((await wait('deploys')).messages.map((m) => m.text)).toContain('add uptime');
    // The new dashboard's chat and another dashboard's are apart.
    expect((await api.dashboardChat.timeline.query({ projectId })).messages).toEqual([]);
    expect((await api.dashboardChat.timeline.query({ projectId, dashboardId: 'other' })).messages).toEqual(
      [],
    );

    await api.dashboardChat.clear.mutate({ projectId, dashboardId: 'deploys' });
    expect((await api.dashboardChat.timeline.query({ projectId, dashboardId: 'deploys' })).messages).toEqual(
      [],
    );

    await api.dashboardChat.send.mutate({ projectId, dashboardId: 'deploys', text: 'again' });
    await wait('deploys');
    d.core.dashboardFiles.save(projectId, {
      version: 1,
      id: 'deploys',
      title: 'Deploys',
      sources: {},
      widgets: [{ id: 'note', type: 'text', x: 0, y: 0, w: 4, h: 1, props: { markdown: 'Hi' } }],
    });
    await api.dashboards.files.remove.mutate({ projectId, id: 'deploys' });
    expect((await api.dashboardChat.timeline.query({ projectId, dashboardId: 'deploys' })).messages).toEqual(
      [],
    );
  });

  it('refuses to chat while Home is turned off', async () => {
    const { api } = d.client();
    await api.features.set.mutate({ id: 'home', on: false });
    await expect(api.home.send.mutate({ text: 'hi' })).rejects.toThrow(/turned off/);
  });
});
