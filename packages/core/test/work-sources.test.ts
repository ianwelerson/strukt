import { git } from '@strukt/git';
import { openDatabase, type Database } from '@strukt/db';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeTracker } from '@strukt/providers/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type Core, type TrackerServerState } from '../src';

let database: Database;
let core: Core;
let registry: ProviderRegistry;
let servers: TrackerServerState[];

const items = [
  { key: 'ENG-12', title: 'Search results jump', status: 'st-todo' },
  { key: 'ENG-14', title: 'Retry webhooks', status: 'st-progress' },
];

beforeEach(() => {
  database = openDatabase({ file: ':memory:' });
  registry = new ProviderRegistry();
  servers = [];
  core = createCore(database, { providers: registry, trackerServers: () => servers });
});
afterEach(async () => {
  await core.shutdown();
  database.close();
});

/** A tracker as Strukt registers it, and connected. */
async function addTracker(id: string, name: string, list = items, tested = true, baseUrl?: string) {
  const tracker = createFakeTracker({ id, displayName: name, items: list, ...(baseUrl ? { baseUrl } : {}) });
  registry.register({ kind: 'tracker', id, displayName: name, auth: 'none', tested }, tracker);
  await core.integrations.connect({ providerId: id, method: 'none' });
  return tracker;
}

describe("Work's notice", () => {
  it('says no tracker is connected, with a way to connect one', () => {
    expect(core.work.board().notice).toMatchObject({
      reason: 'no_tracker',
      action: { kind: 'connect', label: 'Connect a tracker' },
    });
  });

  it('says a tracker server is not mapped, with Map it', () => {
    servers = [{ id: 'linear-mcp', name: 'Linear (MCP)', needsMapping: true, signedOut: false }];
    expect(core.work.board().notice).toEqual({
      reason: 'not_mapped',
      text: 'Linear (MCP) is connected but not mapped. Map it to see its issues in Work.',
      action: { label: 'Map it', kind: 'map', serverId: 'linear-mcp' },
    });
  });

  it('says a tracker server is signed out before anything else', () => {
    servers = [{ id: 'linear-mcp', name: 'Linear (MCP)', needsMapping: true, signedOut: true }];
    expect(core.work.board().notice).toMatchObject({
      reason: 'signed_out',
      action: { kind: 'sign_in' },
    });
  });

  it('says it is fetching, then that nothing is assigned', async () => {
    await addTracker('mcp-linear-mcp', 'Linear (MCP)', [], false);
    expect(core.work.board().notice?.reason).toBe('syncing');
    await core.work.sync();
    expect(core.work.board().notice).toMatchObject({
      reason: 'none_assigned',
      text: 'Nothing in Linear (MCP) is assigned to you. Issues assigned to you show here.',
      action: { kind: 'refresh' },
    });
  });

  it('has no notice once items show', async () => {
    await addTracker('linear', 'Linear');
    await core.work.sync();
    expect(core.work.board().notice).toBeNull();
  });
});

describe('the same tracker twice', () => {
  it('shows each item once when Linear is connected through its API and its MCP server', async () => {
    // Both link to the same workspace's issues.
    await addTracker('linear', 'Linear', items, true, 'https://linear.app/acme');
    await addTracker('mcp-linear-mcp', 'Linear (MCP)', items, false, 'https://linear.app/acme');
    await core.work.sync();
    const board = core.work.board();
    expect(board.cards.map((c) => [c.key, c.provider])).toEqual(
      expect.arrayContaining([
        ['ENG-12', 'linear'],
        ['ENG-14', 'linear'],
      ]),
    );
    expect(board.cards).toHaveLength(2);
    expect(board.sources.find((s) => s.provider === 'mcp-linear-mcp')).toMatchObject({
      sameAs: 'linear',
      teams: ['ENG'],
    });
    expect(board.sources.find((s) => s.provider === 'linear')?.sameAs).toBeNull();
  });

  it('shows both items when two workspaces use the same key', async () => {
    await addTracker('linear', 'Linear', items, true, 'https://linear.app/acme');
    await addTracker('mcp-linear-mcp', 'Linear (MCP)', items, false, 'https://linear.app/other-co');
    await core.work.sync();
    const board = core.work.board();
    expect(board.cards.map((c) => `${c.provider}:${c.key}`).sort()).toEqual([
      'linear:ENG-12',
      'linear:ENG-14',
      'mcp-linear-mcp:ENG-12',
      'mcp-linear-mcp:ENG-14',
    ]);
    expect(board.sources.every((s) => s.sameAs === null)).toBe(true);
  });

  it('fetches a tracker asked for while another fetch runs, right after it', async () => {
    await addTracker('linear', 'Linear');
    await addTracker('mcp-linear-mcp', 'Linear (MCP)', items, false);
    const all = core.work.sync({ provider: 'linear' });
    const next = core.work.sync({ provider: 'mcp-linear-mcp' });
    await all;
    expect((await next).map((r) => r.provider)).toEqual(['mcp-linear-mcp']);
    expect(core.work.board().sources.every((s) => s.syncedAt)).toBe(true);
  });
});

describe('linking a tracker to a project', () => {
  it('offers the one connected tracker to a project with none, an MCP one too', async () => {
    const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'strukt-link-')));
    try {
      const repo = path.join(tmp, 'harbor');
      await git(['init', '-q', '-b', 'main', repo], { cwd: tmp });
      await writeFile(path.join(repo, 'package.json'), JSON.stringify({ name: 'harbor' }));
      const [project] = await core.projects.add({ repoPath: repo });
      const offer = async () =>
        (await core.projectOverview.get({ projectId: project!.id })).integrations.trackerToLink;
      expect(await offer()).toBeNull();
      await addTracker('mcp-linear-mcp', 'Linear (MCP)', items, false);
      expect(await offer()).toEqual({ id: 'mcp-linear-mcp', name: 'Linear (MCP)' });
      // Linked with its team, the way the project page links it.
      core.projects.update({
        projectId: project!.id,
        trackers: [{ integrationId: 'mcp-linear-mcp', keyPrefixes: ['ENG'], matchWords: [] }],
      });
      const o = await core.projectOverview.get({ projectId: project!.id });
      expect(o.integrations.trackerToLink).toBeNull();
      expect(o.integrations.trackers).toEqual([
        { id: 'mcp-linear-mcp', name: 'Linear (MCP)', account: 'you@fake.invalid', state: 'connected' },
      ]);
      // Its items route to the project.
      await core.work.sync();
      expect(core.work.board().cards.every((c) => c.projectId === project!.id)).toBe(true);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
