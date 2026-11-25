/**
 * MCP tools in Home and the project chat. Without a permit the agent's own default would refuse
 * every MCP tool, reads too. With Home's permit: a tool the server marks read-only runs, one that
 * changes things waits for an approval card in the chat (declined: it never runs), and a tool
 * from outside the chat's reach (a project's server, in Home) is refused.
 */
import { createCore, type Core } from '@strukt/core';
import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry, type ToolPermit } from '@strukt/providers';
import { createFakeProvider } from '@strukt/providers/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHome, type HomeService } from '../src/index';

let database: Database;
let core: Core;
let home: HomeService;
let folder: string;
let projectId: string;
let outcomes: string[];
let permits: ToolPermit[];

/** Each line `use <tool>` asks the permit, as Claude's hook would, and waits on an approval. */
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'strukt-home-permit-'));
  database = openDatabase({ file: ':memory:' });
  outcomes = [];
  permits = [];
  const agent = createFakeProvider({
    script: async function* ({ message, session, signal }) {
      const permit = session.options.toolPermit;
      if (permit && !permits.includes(permit)) permits.push(permit);
      for (const m of message.text.matchAll(/^use (\S+)$/gm)) {
        const call = { tool: m[1]!, input: { q: 'x' }, id: m[1]! };
        const v = permit ? permit.check(call) : { decision: 'deny' as const, reason: 'no permit' };
        if (v.decision === 'ask') {
          const a = await permit!.approve(call, v.reason, signal);
          outcomes.push(`${call.tool}: ${a.allow ? 'ran' : 'declined'}`);
        } else outcomes.push(`${call.tool}: ${v.decision === 'allow' ? 'ran' : 'refused'}`);
      }
      yield { type: 'text', text: 'Done.' };
    },
  });
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    agent,
  );
  core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } } });
  core.settings.set({ key: 'ai.provider', value: 'fake' });
  projectId = core.projects.create({ repoPath: join(folder, 'shop'), name: 'shop' }).id;
  home = createHome({
    database,
    core,
    procedures: () => [],
    call: async () => null,
    cwd: folder,
    // As the host gives them: app-wide servers everywhere, the project's only in its chat.
    mcpTools: (p) =>
      p === projectId
        ? { reads: ['mcp__docs__search', 'mcp__shopdb__query'], asks: ['mcp__docs__publish'] }
        : { reads: ['mcp__docs__search'], asks: ['mcp__docs__publish'] },
  });
});
afterEach(async () => {
  await home.shutdown();
  database.close();
  rmSync(folder, { recursive: true, force: true });
});

const until = async (chat: { isRunning(): boolean; idle(): Promise<unknown> }) => {
  for (let i = 0; i < 400 && chat.isRunning(); i++) await new Promise((r) => setTimeout(r, 5));
  await chat.idle();
};
const pending = async (chat: Pick<HomeService, 'store'>) => {
  for (let i = 0; i < 400; i++) {
    const a = chat.store.actions('pending').find((x) => x.kind === 'approval' && x.status === 'pending');
    if (a) return a;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('no approval card');
};

describe("Home's MCP permit", () => {
  it('runs app-wide read tools, refuses a project server and anything unknown', async () => {
    await home.send({
      text: 'use mcp__docs__search\nuse mcp__shopdb__query\nuse Bash\nuse mcp__strukt__spaces_list',
    });
    await until(home);
    expect(outcomes).toEqual([
      'mcp__docs__search: ran',
      'mcp__shopdb__query: refused',
      'Bash: refused',
      'mcp__strukt__spaces_list: ran',
    ]);
    expect(permits[0]!.check({ tool: 'mcp__shopdb__query', input: {}, id: '1' })).toMatchObject({
      decision: 'deny',
      reason: "query from shopdb isn't one of this chat's tools.",
    });
  });

  it("gives a project's chat its project's servers too", async () => {
    const chat = home.project(projectId);
    await chat.send({ text: 'use mcp__shopdb__query\nuse mcp__docs__search' });
    await until(chat);
    expect(outcomes).toEqual(['mcp__shopdb__query: ran', 'mcp__docs__search: ran']);
  });

  it('asks before a tool that changes things, and nothing runs when you decline', async () => {
    await home.send({ text: 'use mcp__docs__publish' });
    const card = await pending(home);
    expect(card.title).toBe('Use publish from docs?');
    expect(card.input).toEqual({ q: 'x' });
    expect(outcomes).toEqual([]);
    home.decline({ actionId: card.id });
    await until(home);
    expect(outcomes).toEqual(['mcp__docs__publish: declined']);
  });

  it('runs it once you confirm the card', async () => {
    await home.send({ text: 'use mcp__docs__publish' });
    const card = await pending(home);
    const done = await home.confirm({ actionId: card.id });
    expect(done.status).toBe('done');
    await until(home);
    expect(outcomes).toEqual(['mcp__docs__publish: ran']);
  });

  it('Always allow runs that tool without a card from then on, in this chat only', async () => {
    await home.send({ text: 'use mcp__docs__publish' });
    const card = await pending(home);
    await home.confirm({ actionId: card.id, always: true });
    await until(home);
    expect(core.alwaysAllow.list({ projectId: 'home' })).toEqual(['mcp__docs__publish']);
    await home.send({ text: 'use mcp__docs__publish' });
    await until(home);
    expect(outcomes).toEqual(['mcp__docs__publish: ran', 'mcp__docs__publish: ran']);
    // A project's chat keeps its own list.
    expect(permits[0]!.check({ tool: 'mcp__docs__publish', input: {}, id: '2' })).toEqual({
      decision: 'allow',
    });
    const chat = home.project(projectId);
    await chat.send({ text: 'use mcp__docs__publish' });
    const asked = await pending(chat);
    expect(asked.title).toBe('Use publish from docs?');
    chat.decline({ actionId: asked.id });
    await until(chat);
  });
});
