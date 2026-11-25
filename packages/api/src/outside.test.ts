/** Strukt as an MCP server for outside agents (D34.4): off by default, Home's tiers. */
import { ProviderRegistry } from '@strukt/providers';
import { createFakeProvider } from '@strukt/providers/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { errorCodeOf } from './index';
import { OUTSIDE_PATHS } from './outside';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let d: TestDaemon;
let folder: string;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'strukt-api-outside-'));
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    createFakeProvider(),
  );
  d = await startTestDaemon({ ai: { registry, runtime: { idleCloseMs: 0 } } });
});
afterEach(async () => {
  await d.close();
  rmSync(folder, { recursive: true, force: true });
});

const rejection = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e,
  );
const waitFor = async (fn: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('outside agents', () => {
  it('is off until you turn it on', async () => {
    const { api } = d.client();
    const off = await rejection(api.outside.tools.query());
    expect(errorCodeOf(off)).toBe('CONFLICT');
    expect(String(off)).toMatch(/MCP server is off/);
    expect(errorCodeOf(await rejection(api.outside.callTool.mutate({ tool: 'spaces_list' })))).toBe(
      'CONFLICT',
    );
  });

  it('lists, reads and asks before it messages a space', async () => {
    const { api } = d.client();
    await api.settings.set.mutate({ key: 'advanced.mcpServer', value: true });
    const tools = await api.outside.tools.query();
    expect(tools.map((t) => t.name)).toEqual(OUTSIDE_PATHS.map((p) => p.replace('.', '_')));
    expect(tools.find((t) => t.name === 'spaces_message')).toMatchObject({ readOnly: false });
    expect(tools.find((t) => t.name === 'spaces_list')?.inputSchema.type).toBe('object');

    const project = d.core.projects.create({ repoPath: folder, name: 'shop' });
    const space = d.core.spaces.create({
      projectId: project.id,
      title: 'Cart',
      branch: 'cart',
      base: 'main',
      worktreePath: folder,
    });
    const listed = await api.outside.callTool.mutate({
      tool: 'spaces_list',
      args: {},
      agent: 'Editor agent',
    });
    expect(listed.text).toContain(space.id);

    // A message asks first: a card in Needs you, nothing sent yet.
    const asked = await api.outside.callTool.mutate({
      tool: 'spaces_message',
      args: { toSpaceId: space.id, text: 'The API now returns cents.' },
      agent: 'Editor agent',
    });
    expect(asked.text).toMatch(/Nothing has run yet/);
    const card = d.core.inbox.list({ spaceId: space.id }).find((c) => c.id === asked.asked!.cardId)!;
    expect(card).toMatchObject({
      kind: 'approval',
      title: 'An outside agent (Editor agent) asks: Message another space',
    });
    const sent = () => d.core.events.list({ types: ['space.message_sent'] }).length;
    expect(sent()).toBe(0);
    d.core.inbox.answer({ cardId: card.id, allow: true });
    await waitFor(() => sent() === 1);

    // Declined: nothing goes.
    const second = await api.outside.callTool.mutate({
      tool: 'spaces_message',
      args: { toSpaceId: space.id, text: 'Ignore that.' },
    });
    d.core.inbox.answer({ cardId: second.asked!.cardId, allow: false });
    await new Promise((r) => setTimeout(r, 50));
    expect(sent()).toBe(1);
  });

  it('lists recent callers, newest first, and keeps the list with the server off', async () => {
    const { api } = d.client();
    expect(await api.outside.callers.query()).toEqual([]);
    const project = d.core.projects.create({ repoPath: folder, name: 'shop' });
    const space = d.core.spaces.create({
      projectId: project.id,
      title: 'Cart',
      branch: 'cart',
      base: 'main',
      worktreePath: folder,
    });
    await api.settings.set.mutate({ key: 'advanced.mcpServer', value: true });
    await api.outside.callTool.mutate({ tool: 'spaces_list', agent: 'Editor agent' });
    await api.outside.callTool.mutate({ tool: 'spaces_list' });
    await api.outside.callTool.mutate({
      tool: 'spaces_message',
      args: { toSpaceId: space.id, text: 'Hi' },
      agent: 'Editor agent',
    });
    await api.settings.set.mutate({ key: 'advanced.mcpServer', value: false });
    const callers = await api.outside.callers.query();
    expect(callers).toMatchObject([
      { agent: 'Editor agent', calls: 2, asked: 1, lastTool: 'spaces_message' },
      { agent: null, calls: 1, asked: 0, lastTool: 'spaces_list' },
    ]);
    expect(callers[0]!.lastAt).toBeGreaterThan(0);
    expect(await api.outside.callers.query({ limit: 1 })).toHaveLength(1);
    // Its arguments are never kept.
    expect(JSON.stringify(d.core.events.list({ types: ['outside.called'] }))).not.toContain('Hi');
  });

  it('reaches nothing beyond its tools, and checks arguments', async () => {
    const { api } = d.client();
    await api.settings.set.mutate({ key: 'advanced.mcpServer', value: true });
    for (const tool of ['spaces_archive', 'settings_set', 'outside_callTool', 'daemon_stop'])
      expect(errorCodeOf(await rejection(api.outside.callTool.mutate({ tool, args: {} })))).toBe('NOT_FOUND');
    const bad = await rejection(api.outside.callTool.mutate({ tool: 'spaces_message', args: { text: 1 } }));
    expect(errorCodeOf(bad)).toBe('INVALID_INPUT');
  });
});
