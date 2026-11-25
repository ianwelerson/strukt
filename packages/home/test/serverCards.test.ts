/**
 * The chat sets up MCP servers with cards, never instructions: Add server (from the repo or the
 * MCP Registry), a field for a server's Keychain secret, and options to pick.
 */
import { createCore, type Core } from '@strukt/core';
import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeProvider } from '@strukt/providers/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHome, type HomeService } from '../src/index';
import { SERVER_SETUP_RULES } from '../src/instructions';

let database: Database;
let core: Core;
let home: HomeService;
let folder: string;
let projectId: string;
let calls: { path: string; input: unknown }[];
let servers: Record<string, unknown>[];
let said: string[];
let envLookup: unknown;

const resendPending = {
  key: 'resend',
  displayName: 'Resend',
  reason: 'new',
  hash: 'h1',
  secrets: ['RESEND_API_KEY'],
  oauth: false,
  preview: {
    id: 'resend',
    command: 'uvx resend-mcp',
    transport: 'stdio',
    env: [],
    runs: 'Runs it.',
    warnings: [],
  },
};

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'strukt-cards-'));
  database = openDatabase({ file: ':memory:' });
  said = [];
  const provider = createFakeProvider({
    script: async function* ({ message }) {
      said.push(message.text.replace(/<snapshot>[\s\S]*?<\/snapshot>\s*/, ''));
      yield { type: 'text', text: 'Noted.' };
    },
  });
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    provider,
  );
  core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } } });
  core.settings.set({ key: 'ai.provider', value: 'fake' });
  projectId = core.projects.create({ repoPath: join(folder, 'mail'), name: 'mail' }).id;
  calls = [];
  servers = [];
  envLookup = { projects: [] };
  home = createHome({
    database,
    core,
    procedures: () => [],
    cwd: folder,
    call: async (path, input) => {
      calls.push({ path, input });
      if (path === 'mcp.forProject') return { servers, pending: [resendPending] };
      if (path === 'mcp.search')
        return {
          servers: [
            {
              name: 'io.example/posthog-mcp',
              title: 'PostHog',
              description: 'Product analytics.',
              installs: [
                {
                  config: {
                    transport: 'stdio',
                    command: 'npx',
                    args: ['-y', 'posthog-mcp'],
                    secretEnv: ['POSTHOG_KEY'],
                  },
                  inputs: [{ name: 'POSTHOG_KEY', description: 'A personal API key.', secret: true }],
                },
              ],
            },
          ],
        };
      if (path === 'mcp.preview') return { id: 'posthog', command: 'npx -y posthog-mcp' };
      if (path === 'mcp.envLookup') return envLookup;
      if (
        path === 'mcp.confirmFromRepo' ||
        path === 'mcp.add' ||
        path === 'mcp.setSecret' ||
        path === 'mcp.addSecret' ||
        path === 'mcp.useEnvSecret'
      )
        return { id: 'resend', status: 'connected', error: null };
      throw new Error(`no ${path}`);
    },
  });
});
afterEach(async () => {
  await home.shutdown();
  database.close();
  rmSync(folder, { recursive: true, force: true });
});

const tool = (name: string) =>
  home
    .project(projectId)
    .tools()
    .find((t) => t.name === name)!;

describe('server setup in the chat', () => {
  it('tells the agent to show cards, never steps or environment variables', () => {
    expect(SERVER_SETUP_RULES).toContain('Never write install');
    expect(SERVER_SETUP_RULES).toContain('never ask them to set an environment variable');
    expect(SERVER_SETUP_RULES).toContain("Never say Strukt can't");
    expect(SERVER_SETUP_RULES).toContain('Never\n  ask the user to paste a key into the chat');
    expect(SERVER_SETUP_RULES).toContain('never as a numbered list');
  });

  it("adds the repo's server from an Add server card, its key going to the Keychain only", async () => {
    const out = await tool('propose_server').run({ server: 'Resend', why: 'The email dashboard reads it.' });
    expect(out.text).toContain('Add server card');
    expect(calls.some((c) => c.path === 'mcp.confirmFromRepo')).toBe(false);
    const chat = home.project(projectId);
    const card = chat.timeline().actions[0]!;
    expect(card).toMatchObject({ kind: 'add_server', status: 'pending' });
    expect(card.found).toMatchObject({
      mode: 'repo',
      key: 'resend',
      hash: 'h1',
      secrets: ['RESEND_API_KEY'],
    });
    const done = await chat.confirm({ actionId: card.id, secrets: { RESEND_API_KEY: 're_secret' } });
    expect(calls.find((c) => c.path === 'mcp.confirmFromRepo')!.input).toEqual({
      projectId,
      key: 'resend',
      hash: 'h1',
      secrets: { RESEND_API_KEY: 're_secret' },
      confirmed: true,
    });
    expect(done.status).toBe('done');
    // The secret is never kept with the card, its result or the chat.
    expect(JSON.stringify(chat.timeline())).not.toContain('re_secret');
  });

  it('adds a server from the MCP Registry with its exact command when the repo has none', async () => {
    const out = await tool('propose_server').run({ server: 'posthog' });
    expect(out.text).toContain('MCP Registry');
    const card = home.project(projectId).timeline().actions[0]!;
    expect(card.found).toMatchObject({
      mode: 'registry',
      displayName: 'PostHog',
      preview: { command: 'npx -y posthog-mcp' },
      notes: { POSTHOG_KEY: 'A personal API key.' },
    });
    await home.project(projectId).confirm({ actionId: card.id, secrets: { POSTHOG_KEY: 'k' } });
    expect(calls.find((c) => c.path === 'mcp.add')!.input).toMatchObject({
      source: 'registry',
      registryName: 'io.example/posthog-mcp',
      projectId,
      confirmed: true,
    });
  });

  it("shows an added server's fix and asks for its key on a card", async () => {
    servers = [
      {
        id: 'resend',
        displayName: 'Resend',
        transport: 'stdio',
        status: 'failed',
        error: "uvx isn't installed on this Mac. It comes with uv. Install uv, then check the server again.",
        enabled: true,
        env: [{ name: 'RESEND_API_KEY', secret: true }],
      },
    ];
    expect((await tool('server_states').run({})).text).toContain('Resend: Needs uv');
    const out = await tool('propose_server').run({ server: 'resend' });
    expect(out.text).toContain('Fix: Install uv…');
    const secret = await tool('ask_secret').run({ server: 'resend' });
    expect(secret.text).toContain('The key never goes in the chat.');
    const chat = home.project(projectId);
    const card = chat.timeline().actions.find((a) => a.kind === 'server_secret')!;
    expect(card.found).toMatchObject({ serverId: 'resend', names: ['RESEND_API_KEY'] });
    await chat.confirm({ actionId: card.id, secrets: { RESEND_API_KEY: 're_2' } });
    expect(calls.find((c) => c.path === 'mcp.setSecret')!.input).toEqual({
      id: 'resend',
      name: 'RESEND_API_KEY',
      value: 're_2',
    });
  });

  it('turns a pick on an options card into the next message', async () => {
    await tool('offer_choices').run({
      question: 'Which dashboard?',
      style: 'cards',
      options: [
        {
          id: 'email',
          title: 'Email health',
          detail: 'Sent and bounced',
          why: 'The sample has both.',
          widgets: ['stat'],
          fields: ['last_event'],
          tools: ['resend/list-emails'],
        },
        {
          id: 'domains',
          title: 'Domains',
          detail: 'Verification state',
          why: 'An unverified domain stops sending.',
          widgets: ['status'],
          fields: ['status'],
          tools: ['resend/list-domains'],
        },
      ],
    });
    const chat = home.project(projectId);
    const card = chat.timeline().actions[0]!;
    // A pick it doesn't offer: nothing runs and the card waits for a real one.
    await expect(chat.confirm({ actionId: card.id, choice: ['nope'] })).rejects.toThrow(/Pick one first/);
    expect(chat.timeline().actions[0]!.status).toBe('pending');
    await tool('offer_choices').run({
      question: 'Which period?',
      style: 'chips',
      options: [
        { id: '7d', title: '7 days' },
        { id: '30d', title: '30 days' },
      ],
    });
    const chips = chat.timeline().actions.find((a) => a.title === 'Which period?')!;
    await chat.confirm({ actionId: chips.id, choice: ['30d'] });
    await chat.idle();
    expect(said.at(-1)).toContain('30 days');
  });

  it('runs the dashboard builder as its own chat, usable while the project chat is busy', async () => {
    const chat = home.project(projectId);
    await chat.send({ text: 'What did we spend?' });
    expect(chat.isRunning()).toBe(true);
    const builder = home.builder(projectId);
    expect(builder).not.toBe(chat);
    await builder.dashboard({});
    await builder.idle();
    await chat.idle();
    const mine = builder.timeline().messages.map((m) => m.text);
    expect(mine).toContain('Suggest dashboards from my servers.');
    expect(chat.timeline().messages.map((m) => m.text)).not.toContain('Suggest dashboards from my servers.');
    // Its instructions keep it to one dashboard, step by step, with cards.
    expect(said.some((t) => t.includes('offer_choices'))).toBe(true);
    // Home's app dashboards have a builder of their own too.
    expect(home.builder(null)).not.toBe(builder);
  });
});

describe('a key in the chat (UF-009)', () => {
  const noKey = {
    id: 'resend',
    displayName: 'Resend',
    transport: 'stdio',
    status: 'needs_auth',
    error: 'Resend has no key set. It likely reads RESEND_API_KEY. Add it.',
    enabled: true,
    env: [],
  };

  it('offers a field for a server that names no key, never "no field for it"', async () => {
    servers = [noKey];
    const out = await tool('ask_secret').run({ server: 'resend' });
    expect(out.text).toContain('a secure field for RESEND_API_KEY');
    expect(out.text).toContain("isn't set in the project's env files");
    const chat = home.project(projectId);
    const card = chat.timeline().actions.find((a) => a.kind === 'server_secret')!;
    expect(card.found).toMatchObject({ names: ['RESEND_API_KEY'], add: true });
    await chat.confirm({ actionId: card.id, secrets: { RESEND_API_KEY: 're_9' } });
    expect(calls.find((c) => c.path === 'mcp.addSecret')!.input).toEqual({
      id: 'resend',
      name: 'RESEND_API_KEY',
      value: 're_9',
    });
    // The value never lands in the chat's timeline.
    expect(JSON.stringify(chat.timeline())).not.toContain('re_9');
  });

  it('offers the value from the project env file and copies it only for a file it offered', async () => {
    servers = [
      { ...noKey, status: 'needs_auth', error: null, env: [{ name: 'RESEND_API_KEY', secret: true }] },
    ];
    envLookup = {
      projects: [
        {
          projectId,
          name: 'mail',
          looked: ['apps/web/.env.local', '.env'],
          found: [{ name: 'RESEND_API_KEY', path: 'apps/web/.env.local', empty: false }],
        },
      ],
    };
    const out = await tool('ask_secret').run({ server: 'resend' });
    expect(out.text).toContain('use RESEND_API_KEY from apps/web/.env.local');
    const chat = home.project(projectId);
    const card = chat.timeline().actions.find((a) => a.kind === 'server_secret')!;
    await expect(
      chat.confirm({ actionId: card.id, fromEnv: { projectId, path: '.env', variable: 'RESEND_API_KEY' } }),
    ).rejects.toThrow(/wasn’t offered/);
    const again = await tool('ask_secret').run({ server: 'resend' });
    expect(again.text).toContain('apps/web/.env.local');
    const next = chat
      .timeline()
      .actions.filter((a) => a.kind === 'server_secret')
      .at(-1)!;
    await chat.confirm({
      actionId: next.id,
      fromEnv: { projectId, path: 'apps/web/.env.local', variable: 'RESEND_API_KEY' },
    });
    expect(calls.find((c) => c.path === 'mcp.useEnvSecret')!.input).toEqual({
      id: 'resend',
      name: 'RESEND_API_KEY',
      variable: 'RESEND_API_KEY',
      projectId,
      path: 'apps/web/.env.local',
      confirmed: true,
    });
  });
});
