import { openDatabase, type Database } from '@strukt/db';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { createFakeTracker, type FakeTracker } from '@strukt/providers/testing';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type Core } from '../src';

// Create ticket: one flow for every connected tracker that can create items.
let tmp: string;
let database: Database;
let core: Core;
let linear: FakeTracker;
let mcp: FakeTracker;

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'strukt-tickets-')));
  database = openDatabase({ file: ':memory:' });
  linear = createFakeTracker({
    id: 'linear',
    displayName: 'Linear',
    items: [
      { key: 'HBR-12', title: 'Rate limit', status: 'st-todo', labels: ['api'] },
      { key: 'WEB-3', title: 'Hero', status: 'st-todo', labels: ['design'] },
    ],
  });
  // A tracker mapped from an MCP server, with no create tool.
  mcp = createFakeTracker({ id: 'mcp-jira', displayName: 'Jira (MCP)' });
  (mcp.capabilities as Set<string>).delete('createItem');
  const providers = new ProviderRegistry()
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
    )
    .register(
      { kind: 'tracker', id: 'mcp-jira', displayName: 'Jira (MCP)', auth: 'none', tested: false },
      mcp,
    );
  core = createCore(database, { providers, secrets: memorySecretStore(), dataDir: path.join(tmp, 'data') });
});

afterEach(async () => {
  await core.shutdown();
  database.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('Create ticket', () => {
  it('lists nothing until a tracker is connected', async () => {
    expect(await core.tickets.trackers()).toEqual({ trackers: [], cannotCreate: [] });
  });

  it('lists trackers that can create, with their teams, and files a ticket after you confirm', async () => {
    await core.integrations.connect({ providerId: 'linear', secret: 'lin_api_testkey' });
    await core.integrations.connect({ providerId: 'mcp-jira', method: 'none' });
    const listed = await core.tickets.trackers();
    expect(listed.cannotCreate).toEqual(['Jira (MCP)']);
    expect(listed.trackers).toHaveLength(1);
    expect(listed.trackers[0]).toMatchObject({ id: 'linear', name: 'Linear', problem: null });
    expect(listed.trackers[0]!.containers.map((c) => c.key)).toEqual(['HBR', 'WEB']);
    expect(listed.trackers[0]!.containers[0]!.labels).toEqual(['api', 'design']);

    // Never without the confirm.
    await expect(
      core.tickets.create({ tracker: 'linear', title: 'Price rounds down' } as never),
    ).rejects.toThrow();
    const created = await core.tickets.create({
      tracker: 'linear',
      container: 'WEB',
      title: 'Price rounds down',
      description: 'In `src/price.ts`, line 4.',
      labels: ['design'],
      confirmed: true,
    });
    expect(created.ref.key).toMatch(/^WEB-\d+$/);
    expect(linear.items.at(-1)).toMatchObject({ title: 'Price rounds down', labels: ['design'] });
    expect(linear.calls).toContain('createItem Price rounds down');
  });

  it('refuses a tracker that is not connected or cannot create', async () => {
    await expect(core.tickets.create({ tracker: 'linear', title: 'x', confirmed: true })).rejects.toThrow(
      /isn’t connected/,
    );
    await core.integrations.connect({ providerId: 'mcp-jira', method: 'none' });
    await expect(core.tickets.create({ tracker: 'mcp-jira', title: 'x', confirmed: true })).rejects.toThrow(
      /can’t create tickets/,
    );
  });
});
