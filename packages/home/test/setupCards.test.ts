/**
 * Setup cards (WP4): the chats propose setup with cards and only the user confirms. Linking a
 * tracker and its team, this chat's model, mapping a tracker server, and Create ticket. And no
 * secret value ever reaches the chat, a card's stored data or a log.
 */
import { createCore, type Core } from '@strukt/core';
import { openDatabase, type Database } from '@strukt/db';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { createFakeProvider, createFakeTracker } from '@strukt/providers/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHome, type HomeService } from '../src/index';
import { SERVER_SETUP_RULES, SETUP_CARD_RULES } from '../src/instructions';
import { routerTools, type RouterProcedure } from '../src/tools';

let database: Database;
let core: Core;
let home: HomeService;
let folder: string;
let projectId: string;
let calls: { path: string; input: unknown }[];
let errors: string[];
let said: string[];
let instructions: string[];
let failSecret: boolean;

const SECRET = 're_live_7f3k9QpSecretValue';

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'strukt-setup-'));
  database = openDatabase({ file: ':memory:' });
  said = [];
  instructions = [];
  errors = [];
  failSecret = false;
  const agent = createFakeProvider({
    script: async function* ({ message }) {
      said.push(message.text);
      yield { type: 'text', text: 'Noted.' };
    },
  });
  const start = agent.startSession.bind(agent);
  agent.startSession = (options) => {
    instructions.push(options.instructions ?? '');
    return start(options);
  };
  const linear = createFakeTracker({
    id: 'linear',
    displayName: 'Linear',
    items: [
      { key: 'HBR-12', title: 'Rate limit', status: 'st-todo', labels: ['api'] },
      { key: 'WEB-3', title: 'Hero', status: 'st-todo', labels: ['design'] },
    ],
  });
  const registry = new ProviderRegistry()
    .register({ kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true }, agent)
    .register(
      {
        kind: 'tracker',
        id: 'linear',
        displayName: 'Linear',
        auth: 'api_key',
        secret: 'linear.apiKey',
        tested: true,
      },
      linear,
    );
  core = createCore(database, {
    ai: { registry, runtime: { idleCloseMs: 0 } },
    secrets: memorySecretStore(),
    dataDir: join(folder, 'data'),
  });
  core.settings.set({ key: 'ai.provider', value: 'fake' });
  await core.integrations.connect({ providerId: 'linear', secret: 'lin_api_testkey' });
  projectId = core.projects.create({ repoPath: join(folder, 'web'), name: 'web' }).id;
  calls = [];
  home = createHome({
    database,
    core,
    procedures: () => [],
    cwd: folder,
    onError: (e) => errors.push(e instanceof Error ? `${e.message} ${e.stack}` : String(e)),
    call: async (path, input) => {
      calls.push({ path, input });
      if (path === 'projects.update') return core.projects.update(input as never);
      if (path === 'mcp.list')
        return [
          {
            id: 'jira',
            displayName: 'Jira',
            category: 'tracker',
            needsMapping: true,
            mapping: null,
            scope: 'app',
            status: 'connected',
            enabled: true,
            transport: 'stdio',
            env: [{ name: 'JIRA_TOKEN', secret: true }],
          },
        ];
      if (path === 'mcp.forProject')
        return {
          servers: [
            {
              id: 'resend',
              displayName: 'Resend',
              status: 'connected',
              enabled: true,
              transport: 'stdio',
              env: [{ name: 'RESEND_API_KEY', secret: true }],
            },
          ],
          pending: [
            {
              key: 'postmark',
              displayName: 'Postmark',
              reason: 'new',
              hash: 'h1',
              secrets: ['POSTMARK_TOKEN'],
              oauth: false,
              preview: { id: 'postmark', command: 'npx -y postmark-mcp', transport: 'stdio' },
            },
          ],
        };
      if (path === 'mcp.autoMap') return { result: 'mapped', server: { displayName: 'Jira' } };
      if (path === 'mcp.setSecret') {
        // A server that echoes what it was given in its error.
        if (failSecret)
          throw new Error(`Resend refused the key ${(input as { value: string }).value}: unauthorized`);
        return { id: 'resend', status: 'connected', error: null };
      }
      throw new Error(`no ${path}`);
    },
  });
});
afterEach(async () => {
  await home.shutdown();
  await core.shutdown();
  database.close();
  rmSync(folder, { recursive: true, force: true });
});

const chatTool = (name: string, chat = home.project(projectId)) => chat.tools().find((t) => t.name === name)!;

describe('setup cards', () => {
  it('tell the chats to propose cards and never write steps', async () => {
    expect(SETUP_CARD_RULES).toContain('Never write manual steps');
    for (const kind of ['link_tracker', 'chat_model', 'map_tracker', 'create_ticket'])
      expect(SETUP_CARD_RULES).toContain(kind);
    // Both Home and a project chat carry the rules.
    await home.send({ text: 'Hi' });
    await home.idle();
    await home.project(projectId).send({ text: 'Hi' });
    await home.project(projectId).idle();
    expect(instructions).toHaveLength(2);
    for (const text of instructions) {
      expect(text).toContain(SETUP_CARD_RULES);
      expect(text).toContain(SERVER_SETUP_RULES);
    }
  });

  it('links a tracker and its team to the project only after you confirm', async () => {
    const out = await chatTool('propose_setup').run({ kind: 'link_tracker', tracker: 'linear', team: 'WEB' });
    expect(out.isError).toBeFalsy();
    const chat = home.project(projectId);
    const card = chat.timeline().actions[0]!;
    expect(card).toMatchObject({ kind: 'setup', status: 'pending' });
    expect(card.found).toMatchObject({ setup: 'link_tracker', tracker: 'linear', team: 'WEB' });
    // Nothing changed yet.
    expect(calls.some((c) => c.path === 'projects.update')).toBe(false);
    expect(core.projects.summary(projectId).trackers ?? []).toEqual([]);
    // You pick another team on the card, then confirm.
    const done = await chat.confirm({ actionId: card.id, link: { tracker: 'linear', team: 'HBR' } });
    expect(done.status).toBe('done');
    expect(core.projects.summary(projectId).trackers).toEqual([
      { integrationId: 'linear', keyPrefixes: ['HBR'], matchWords: [] },
    ]);
  });

  it('asks Home which project, and says when no tracker is connected', async () => {
    const which = await chatTool('propose_setup', home).run({ kind: 'link_tracker' });
    expect(which.isError).toBe(true);
    expect(which.text).toContain('Which project?');
    await core.integrations.disconnect({ providerId: 'linear' });
    const none = await chatTool('propose_setup', home).run({ kind: 'link_tracker', project: 'web' });
    expect(none.text).toContain('propose_server');
  });

  it("switches this chat's model and effort after you confirm", async () => {
    const chat = home.project(projectId);
    await chatTool('propose_setup').run({ kind: 'chat_model', model: 'fake-large', effort: 'low' });
    const card = chat.timeline().actions[0]!;
    expect(card.found).toMatchObject({ setup: 'chat_model', model: 'fake-large', effort: 'low' });
    // Before: automatic model choice's chat effort.
    expect((await chat.modelChoice()).effort).toBe('medium');
    await chat.confirm({ actionId: card.id });
    expect(await chat.modelChoice()).toMatchObject({ model: 'fake-large', effort: 'low' });
    const bad = await chatTool('propose_setup').run({ kind: 'chat_model', model: 'nope' });
    expect(bad.isError).toBe(true);
  });

  it('maps a tracker server after you confirm', async () => {
    const chat = home.project(projectId);
    await chatTool('propose_setup').run({ kind: 'map_tracker', server: 'Jira' });
    const card = chat.timeline().actions[0]!;
    expect(calls.some((c) => c.path === 'mcp.autoMap')).toBe(false);
    const done = await chat.confirm({ actionId: card.id });
    expect(calls.find((c) => c.path === 'mcp.autoMap')!.input).toEqual({ id: 'jira' });
    expect(done.result).toEqual({ serverId: 'jira', result: 'mapped' });
  });

  it('opens Create ticket prefilled, and records the ticket the dialog filed', async () => {
    const chat = home.project(projectId);
    await chatTool('propose_setup').run({
      kind: 'create_ticket',
      title: 'Price rounds down',
      description: 'Seen in the pricing page.',
    });
    const card = chat.timeline().actions[0]!;
    expect(card.found).toMatchObject({
      setup: 'create_ticket',
      title: 'Price rounds down',
      description: 'Seen in the pricing page.',
      projectId,
    });
    // The card never files a ticket itself: the dialog does, then the card records it. Confirmed
    // before that, it says so and keeps waiting.
    await expect(chat.confirm({ actionId: card.id })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(chat.timeline().actions[0]!.status).toBe('pending');
    const done = await chat.confirm({
      actionId: card.id,
      done: { ticket: { key: 'WEB-4', url: 'https://linear.example/WEB-4' } },
    });
    expect(done).toMatchObject({ status: 'done', result: { key: 'WEB-4' } });
  });

  it('records a server added in the shared add flow', async () => {
    const chat = home.project(projectId);
    await chatTool('propose_server').run({ server: 'Postmark' });
    const card = chat.timeline().actions[0]!;
    expect(card.found).toMatchObject({ mode: 'repo', key: 'postmark' });
    await expect(chat.confirm({ actionId: card.id, done: { serverId: 'nope' } })).resolves.toMatchObject({
      status: 'failed',
    });
    await chatTool('propose_server').run({ server: 'Postmark' });
    const again = chat.timeline().actions.at(-1)!;
    const done = await chat.confirm({ actionId: again.id, done: { serverId: 'resend' } });
    expect(done).toMatchObject({ status: 'done', result: { serverId: 'resend', status: 'connected' } });
  });

  it('keeps tickets and mapping out of the chat as tools of their own', () => {
    const proc = (path: string, tier: 'read' | 'confirm' | 'never'): RouterProcedure => ({
      path,
      kind: 'mutation',
      meta: { tier, title: path, description: '' },
      input: undefined,
    });
    const tools = routerTools([proc('tickets.create', 'never'), proc('mcp.autoMap', 'never')], {
      call: async () => null,
      confirm: async () => ({ actionId: 'x' }),
      features: () => true,
    });
    expect(tools).toEqual([]);
  });
});

describe('secrets never reach the chat', () => {
  /** Every row of every table, as text. */
  const everything = () => {
    const sqlite = database.sqlite;
    const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
      name: string;
    }[];
    return tables.map((t) => JSON.stringify(sqlite.prepare(`SELECT * FROM "${t.name}"`).all())).join('\n');
  };

  it('keeps a typed secret out of the chat, the card, the database and the logs, even when it fails', async () => {
    const chat = home.project(projectId);
    await chatTool('ask_secret').run({ server: 'resend' });
    const card = chat.timeline().actions[0]!;
    await chat.confirm({ actionId: card.id, secrets: { RESEND_API_KEY: SECRET } });
    expect(calls.find((c) => c.path === 'mcp.setSecret')!.input).toMatchObject({ value: SECRET });

    failSecret = true;
    await chatTool('ask_secret').run({ server: 'resend' });
    const second = chat.timeline().actions.at(-1)!;
    const failed = await chat.confirm({ actionId: second.id, secrets: { RESEND_API_KEY: SECRET } });
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('••••');

    // The next message tells the agent what happened, never the value.
    await chat.send({ text: 'Did it work?' });
    await chat.idle();
    expect(said.at(-1)).toContain('failed');

    expect(JSON.stringify(chat.timeline())).not.toContain(SECRET);
    expect(said.join('\n')).not.toContain(SECRET);
    expect(errors.join('\n')).not.toContain(SECRET);
    expect(everything()).not.toContain(SECRET);
  });
});
