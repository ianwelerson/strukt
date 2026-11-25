/**
 * The dashboard builder's chat (D18.7): one per dashboard and one for a new dashboard, kept
 * across closing the panel and restarts, cleared on request. A start racing another start, or
 * the same options offered twice, never shows a message twice.
 */
import { createCore, type Core } from '@strukt/core';
import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry, type AgentEvent } from '@strukt/providers';
import { createFakeProvider } from '@strukt/providers/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { builderScope, createHome, type HomeService } from '../src/index';

let database: Database;
let core: Core;
let home: HomeService;
let folder: string;
let projectId: string;
/** What each turn was sent, without the snapshot. */
let said: string[];

const CARDS = {
  question: 'Which dashboard should I plan?',
  style: 'cards',
  multiple: true,
  options: [
    {
      id: 'deploys',
      title: 'Deploys',
      detail: 'Failed and recent deploys',
      why: '1 of 2 deploys failed',
      widgets: ['stat'],
      fields: ['state'],
      tools: ['hosting/list_deployments'],
    },
    {
      id: 'apps',
      title: 'Deploys by app',
      detail: 'Deploys per app',
      why: 'Two apps deploy',
      widgets: ['bar'],
      fields: ['app'],
      tools: ['hosting/list_deployments'],
    },
  ],
};

function makeHome() {
  return createHome({ database, core, procedures: () => [], cwd: folder, call: async () => ({}) });
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'strukt-builder-'));
  database = openDatabase({ file: ':memory:' });
  said = [];
  const provider = createFakeProvider({
    script: async function* ({ message, session }) {
      const text = message.text.replace(/<snapshot>[\s\S]*?<\/snapshot>\s*/, '');
      said.push(text);
      const offer = session.options.hostTools?.tools.find((t) => t.name === 'offer_choices');
      if (offer && /Suggest dashboards/.test(text)) {
        // Offers once, then again with the very same options (a retried call).
        for (const n of [1, 2]) {
          yield {
            type: 'tool_use',
            id: `c${n}`,
            name: 'mcp__strukt__offer_choices',
            input: CARDS,
          } as AgentEvent;
          const out = await offer.run(CARDS);
          yield { type: 'tool_result', toolUseId: `c${n}`, ok: !out.isError, output: out.text } as AgentEvent;
        }
        return;
      }
      yield { type: 'text', text: 'Noted.' };
    },
  });
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    provider,
  );
  core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } } });
  core.settings.set({ key: 'ai.provider', value: 'fake' });
  projectId = core.projects.create({ repoPath: join(folder, 'web'), name: 'web' }).id;
  home = makeHome();
});
afterEach(async () => {
  await home.shutdown();
  database.close();
  rmSync(folder, { recursive: true, force: true });
});

const texts = (b: ReturnType<HomeService['builder']>) => b.timeline().messages.map((m) => m.text);

describe('the dashboard builder chat', () => {
  it('starts one turn when two starts race, so nothing shows twice', async () => {
    const builder = home.builder(projectId);
    const both = await Promise.allSettled([builder.dashboard({}), builder.dashboard({})]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await builder.idle();
    const t = builder.timeline();
    expect(t.messages.filter((m) => m.kind === 'user')).toHaveLength(1);
    expect(said).toHaveLength(1);
    // The agent offered the same options twice: one card shows.
    expect(t.actions.filter((a) => a.kind === 'choose')).toHaveLength(1);
    expect(t.messages.filter((m) => m.kind === 'action')).toHaveLength(1);
  });

  it('replaces options still waiting when the chat offers others', async () => {
    const builder = home.builder(projectId);
    const offer = builder.tools().find((t) => t.name === 'offer_choices')!;
    await offer.run(CARDS);
    const out = await offer.run({
      question: 'Which period?',
      style: 'chips',
      options: [
        { id: '7d', title: 'Last 7 days' },
        { id: '30d', title: 'Last 30 days' },
      ],
    });
    expect(out.isError).toBeFalsy();
    const [first, second] = builder.timeline().actions;
    expect(first).toMatchObject({ status: 'declined', result: { replaced: true } });
    expect(second).toMatchObject({ status: 'pending', title: 'Which period?' });
  });

  it('marks a pick as the card it came from, so the chat shows it once', async () => {
    const builder = home.builder(projectId);
    await builder
      .tools()
      .find((t) => t.name === 'offer_choices')!
      .run(CARDS);
    const card = builder.timeline().actions[0]!;
    await builder.confirm({ actionId: card.id, choice: ['deploys'] });
    await builder.idle();
    const pick = builder.timeline().messages.find((m) => m.kind === 'user')!;
    expect(pick).toMatchObject({ text: 'Deploys', data: { pick: card.id } });
  });

  it('keeps one chat per dashboard and one for a new dashboard, across restarts', async () => {
    const fresh = home.builder(projectId);
    const deploys = home.builder(projectId, 'deploys');
    expect(home.builder(projectId, 'deploys')).toBe(deploys);
    expect(deploys).not.toBe(fresh);
    await deploys.send({ text: 'Add uptime' });
    await deploys.idle();
    expect(texts(deploys)).toEqual(['Add uptime', 'Noted.']);
    expect(texts(fresh)).toEqual([]);
    // Each message in a dashboard's chat names its dashboard.
    expect(said.at(-1)).toContain('<dashboard id="deploys">');

    // A restart: a new Home on the same database reads the chat back.
    await home.shutdown();
    home = makeHome();
    const again = home.builder(projectId, 'deploys');
    expect(texts(again)).toEqual(['Add uptime', 'Noted.']);
    // Starting it again goes on in the same chat, in the same chapter.
    const chapter = again.timeline().chapter!.id;
    await again.send({ text: 'And a list of failures' });
    await again.idle();
    expect(again.timeline().chapter!.id).toBe(chapter);
    expect(texts(again)).toEqual(['Add uptime', 'Noted.', 'And a list of failures', 'Noted.']);
  });

  it('a start in a chat with history goes on in it', async () => {
    const builder = home.builder(projectId);
    await builder.dashboard({});
    await builder.idle();
    const chapter = builder.timeline().chapter!.id;
    await builder.dashboard({ server: 'hosting' });
    await builder.idle();
    const t = builder.timeline();
    expect(t.chapter!.id).toBe(chapter);
    expect(t.messages.filter((m) => m.kind === 'user').map((m) => m.text)).toEqual([
      'Suggest dashboards from my servers.',
      'Make a dashboard from the hosting server.',
    ]);
  });

  it('clears a chat on request and leaves the others', async () => {
    const deploys = home.builder(projectId, 'deploys');
    const other = home.builder(projectId, 'incidents');
    await deploys.send({ text: 'Add uptime' });
    await deploys.idle();
    await other.send({ text: 'Drop the list' });
    await other.idle();
    await deploys.clear();
    expect(deploys.timeline().messages).toEqual([]);
    expect(deploys.timeline().chapter).toBeNull();
    expect(texts(other)).toEqual(['Drop the list', 'Noted.']);
    // A new chat starts on the next message.
    await deploys.send({ text: 'Start over' });
    await deploys.idle();
    expect(texts(deploys)).toEqual(['Start over', 'Noted.']);
  });

  it('forgets a deleted dashboard’s chat', async () => {
    const deploys = home.builder(projectId, 'deploys');
    await deploys.send({ text: 'Add uptime' });
    await deploys.idle();
    await home.forgetBuilder(projectId, 'deploys');
    expect(home.builder(projectId, 'deploys').timeline().messages).toEqual([]);
  });

  it('keeps Home’s app dashboards apart from a project’s', () => {
    expect(builderScope(null, null)).toBe('dashboards:#new');
    expect(builderScope(projectId, 'deploys')).toBe(`dashboards:${projectId}#deploys`);
    expect(home.builder(null, 'deploys')).not.toBe(home.builder(projectId, 'deploys'));
  });
});
