/**
 * Approvals (brief 8.3, ADR 0027's tiers). Every `confirm` procedure, as a chat's tool, only makes
 * a card and runs nothing; every `never` procedure is out of reach of Home, the project chat and
 * the dashboard builder, even through a forged card; and the full tier list is a snapshot, so a
 * tier that changes shows in review.
 */
import { createHome, routerTools, toolNameOf, type HomeService, type RouterProcedure } from '@strukt/home';
import { ProviderRegistry, type SessionOptions } from '@strukt/providers';
import { createFakeProvider } from '@strukt/providers/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listProcedures } from './index';
import { startTestDaemon, type TestDaemon } from './test-helpers';

const procedures = () => listProcedures() as RouterProcedure[];
const byPath = new Map(listProcedures().map((p) => [p.path, p]));

describe('tiers', () => {
  it('lists every procedure with its tier (a changed tier shows here)', () => {
    const tiers = Object.fromEntries(
      listProcedures()
        .map((p) => [p.path, `${p.meta?.tier}${p.kind === 'subscription' ? ' (subscription)' : ''}`] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
    );
    expect(tiers).toMatchSnapshot();
  });

  it('gives every confirm-tier procedure a card that runs nothing until you confirm', async () => {
    const confirm = procedures().filter((p) => p.meta?.tier === 'confirm');
    expect(confirm.length).toBeGreaterThan(100);
    const called: string[] = [];
    const cards: string[] = [];
    // Inputs aren't checked here (each tool checks its own); what matters is where a call goes.
    const tools = routerTools(
      confirm.map((p) => ({ ...p, input: undefined })),
      {
        call: async (path) => {
          called.push(path);
          return {};
        },
        confirm: async (p) => {
          cards.push(p.path);
          return { actionId: `act-${cards.length}` };
        },
        features: () => true,
      },
    );
    expect(tools).toHaveLength(confirm.length);
    for (const p of confirm) {
      const tool = tools.find((t) => t.name === toolNameOf(p.path))!;
      expect(tool.readOnly, p.path).toBe(false);
      expect(tool.description, p.path).toContain('Asks the user first');
      const out = await tool.run({});
      expect(out.isError, p.path).toBeFalsy();
      expect(out.text, p.path).toContain('Nothing has run yet.');
    }
    expect(cards).toEqual(confirm.map((p) => p.path));
    expect(called).toEqual([]);
  });

  it('previews a card only with a read procedure that exists', () => {
    for (const p of procedures().filter((x) => x.meta?.card)) {
      expect(p.meta?.tier, p.path).toBe('confirm');
      expect(byPath.get(p.meta!.card!)?.meta?.tier, `${p.path} → ${p.meta!.card}`).toBe('read');
    }
  });
});

// ----- the chats, over the API -----

let d: TestDaemon | undefined;
const dirs: string[] = [];
afterEach(async () => {
  await d?.close();
  d = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function start() {
  const folder = mkdtempSync(join(tmpdir(), 'strukt-approvals-'));
  dirs.push(folder);
  const registry = new ProviderRegistry();
  const fake = createFakeProvider({
    script: async function* () {
      yield { type: 'text', text: 'ok' };
    },
  });
  registry.register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    fake,
  );
  let home!: HomeService;
  d = await startTestDaemon({ ai: { registry, runtime: { idleCloseMs: 0 } } }, (core, call) => ({
    home: (home = createHome({ database: core.database, core, procedures, call, cwd: folder })),
  }));
  d.core.settings.set({ key: 'ai.provider', value: 'fake' });
  const project = d.core.projects.create({ repoPath: folder, name: 'web' });
  return { fake, home, projectId: project.id };
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(ok()).toBe(true);
};

describe('never-tier procedures', () => {
  const never = listProcedures()
    .filter((p) => p.meta?.tier === 'never')
    .map((p) => toolNameOf(p.path));

  it('are no tool in Home, the project chat or the dashboard builder', async () => {
    const { fake, projectId } = await start();
    const { api } = d!.client();
    await api.home.send.mutate({ text: 'hi' });
    await api.projectChat.send.mutate({ projectId, text: 'hi' });
    await api.dashboardChat.start.mutate({ projectId });
    await api.dashboardChat.start.mutate({});
    await until(() => fake.started.length >= 4);
    const names = (s: SessionOptions) => s.hostTools?.tools.map((t) => t.name) ?? [];
    expect(never.length).toBeGreaterThan(50);
    for (const s of fake.started) {
      // Only Strukt's own tools: no files, shell or web.
      expect(s.hostTools?.only).toBe(true);
      expect(names(s).length).toBeGreaterThan(20);
      expect(names(s).filter((n) => never.includes(n))).toEqual([]);
    }
  });

  it('never run from a card, even a forged one', async () => {
    const { home } = await start();
    const { api } = d!.client();
    const action = home.store.createAction({
      chapterId: null,
      kind: 'call',
      path: 'daemon.stop',
      title: 'Stop the engine',
      input: {},
    });
    const out = await api.home.confirm.mutate({ actionId: action.id });
    expect(out).toMatchObject({ status: 'failed', error: expect.stringContaining("can't run from a chat") });
    expect(d!.stops).toEqual([]);
  });
});
