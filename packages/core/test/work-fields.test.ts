/**
 * Field changes in Work (item 19): an item's priority, title and assignee change in its tracker
 * only after you confirm, then read back. Someone the tracker doesn't list is refused before
 * anything is sent, a tracker that turns the change down says so plainly, and a space's agent
 * asks with an approval card first: declined, nothing changes. A fake tracker, no network.
 */
import { eq, openDatabase, workItems, type Database } from '@strukt/db';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { createFakeTracker, type FakeTracker } from '@strukt/providers/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, ticketTool, type ApprovalRequest, type Core } from '../src';

let folder: string;
let database: Database;
let core: Core;
let linear: FakeTracker;

async function start(options: Parameters<typeof createFakeTracker>[0] = {}) {
  linear = createFakeTracker({
    id: 'linear',
    displayName: 'Linear',
    items: [
      {
        key: 'HBR-12',
        title: 'Rate limit the export',
        status: 'st-todo',
        priority: { level: 'medium', name: 'Medium' },
      },
      { key: 'HBR-14', title: 'Waitlist export', status: 'st-todo' },
    ],
    ...options,
  });
  const providers = new ProviderRegistry().register(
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
  core = createCore(database, { providers, secrets: memorySecretStore(), dataDir: join(folder, 'data') });
  await core.integrations.connect({ providerId: 'linear', secret: 'lin_api_testkey' });
  await core.work.sync({}, true);
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'strukt-work-fields-'));
  database = openDatabase({ file: ':memory:' });
});
afterEach(() => {
  database.close();
  rmSync(folder, { recursive: true, force: true });
});

const ID = 'linear:HBR-12';
const card = () => core.work.board().cards.find((c) => c.workItemId === ID)!;
const changes = () => linear.calls.filter((c) => /^set(Priority|Title|Assignee)/.test(c));

describe('changing fields of a Work item', () => {
  it('says which fields its tracker can change, on the card', async () => {
    await start();
    expect(card().edits).toEqual(['priority', 'title', 'assignee']);
  });

  it('changes the priority, reads it back and shows it on the card', async () => {
    await start();
    const back = await core.work.setPriority({ workItemId: ID, priority: 'urgent' });
    expect(back.priority).toEqual({ level: 'urgent', name: 'Urgent' });
    expect(card().priority).toEqual({ level: 'urgent', name: 'Urgent' });
    await core.work.setPriority({ workItemId: ID, priority: 'none' });
    expect(card().priority).toBeNull();
    expect(changes()).toEqual(['setPriority HBR-12 urgent', 'setPriority HBR-12 none']);
  });

  it('takes the bare key a chat names an item by', async () => {
    await start();
    const back = await core.work.setPriority({ workItemId: 'HBR-12', priority: 'high' });
    expect(back.priority).toMatchObject({ level: 'high' });
    await expect(core.work.setPriority({ workItemId: 'HBR-99', priority: 'high' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('renames an item and keeps the new title', async () => {
    await start();
    await core.work.setTitle({ workItemId: ID, title: 'Rate limit exports per key' });
    expect(card().title).toBe('Rate limit exports per key');
    expect(linear.items[0]!.title).toBe('Rate limit exports per key');
  });

  it('assigns by name or email, and an item given away leaves your Work', async () => {
    await start();
    expect((await core.work.assignees({ workItemId: ID })).map((u) => u.name)).toEqual([
      'You',
      'Sam Rivera',
      'Ana Costa',
    ]);
    const back = await core.work.setAssignee({ workItemId: ID, assignee: 'sam@fake.invalid' });
    expect(back.assignee).toMatchObject({ id: 'u-sam' });
    expect(core.work.board().cards.some((c) => c.workItemId === ID)).toBe(false);
    // Given back to you, it is in your Work again without waiting for the next refresh.
    await core.work.setAssignee({ workItemId: ID, assignee: 'me' });
    expect(core.work.board().cards.some((c) => c.workItemId === ID)).toBe(true);
  });

  it('finds someone by another name the tracker knows them by', async () => {
    await start({
      users: [
        { id: 'u-me', name: 'you', me: true },
        { id: 'u-sam', name: 'sam', aliases: ['Sam Rivera'] },
      ],
    });
    const back = await core.work.setAssignee({ workItemId: ID, assignee: 'Sam Rivera' });
    expect(back.assignee).toMatchObject({ id: 'u-sam' });
  });

  it('refuses someone the tracker does not list, and sends nothing', async () => {
    await start();
    await expect(core.work.setAssignee({ workItemId: ID, assignee: 'Robin Unknown' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message:
        'Linear has no one called "Robin Unknown" who can take HBR-12. Pick someone it lists. Nothing was changed.',
    });
    expect(changes()).toEqual([]);
  });

  it('says plainly when the tracker turns it down, and nothing changes', async () => {
    await start({ refuseFieldEdits: true });
    await expect(core.work.setPriority({ workItemId: ID, priority: 'low' })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: "Linear refused: you don't have permission to change this issue. Nothing was changed.",
    });
    expect(card().priority).toEqual({ level: 'medium', name: 'Medium' });
  });

  it("refuses a change the tracker can't make, by name", async () => {
    await start({ noFieldEdits: true });
    expect(card().edits).toEqual([]);
    await expect(core.work.setTitle({ workItemId: ID, title: 'x' })).rejects.toThrow(
      "Linear can't change titles from Strukt.",
    );
  });
});

describe("a space's agent changing its ticket", () => {
  async function withSpace() {
    await start();
    const project = core.projects.create({ repoPath: join(folder, 'harbor'), name: 'harbor' });
    const space = core.spaces.create({
      projectId: project.id,
      title: 'Rate limit',
      branch: 'b',
      base: 'main',
    });
    database.db.update(workItems).set({ spaceId: space.id }).where(eq(workItems.id, ID)).run();
    const asked: ApprovalRequest[] = [];
    let answer = false;
    const tool = ticketTool(
      space.id,
      {
        database,
        spaces: core.spaces,
        work: core.work,
        trackerName: () => 'Linear',
        edits: () => ['priority', 'title', 'assignee'],
      },
      async (r) => {
        asked.push(r);
        return { allow: answer };
      },
    );
    return { tool, asked, allow: () => (answer = true) };
  }

  it('asks with one card for every field, and changes nothing when you decline', async () => {
    const { tool, asked } = await withSpace();
    const out = await tool.run({ priority: 'high', assignee: 'Sam Rivera' });
    expect(asked).toEqual([
      {
        title: 'Change HBR-12 in Linear?',
        body: 'The agent wants to change HBR-12 in Linear. Strukt reads it back after.',
        detail: 'Priority: Medium → High\nAssignee: → Sam Rivera',
      },
    ]);
    expect(out).toEqual({ text: "The user didn't allow it. Nothing changed in Linear.", isError: true });
    expect(changes()).toEqual([]);
  });

  it('makes the changes once you allow them', async () => {
    const { tool, allow } = await withSpace();
    allow();
    const out = await tool.run({ priority: 'high', title: 'Rate limit per key' });
    expect(out.text).toBe('HBR-12 in Linear now has priority High, title "Rate limit per key".');
    expect(changes()).toEqual(['setPriority HBR-12 high', 'setTitle HBR-12 Rate limit per key']);
  });

  it('refuses an unknown person before asking, and any ticket but its own', async () => {
    const { tool, asked } = await withSpace();
    expect((await tool.run({ assignee: 'nobody@else.invalid' })).text).toMatch(
      /^Linear has no one called "nobody@else\.invalid" who can take HBR-12\. People it lists: You, Sam Rivera, Ana Costa\. Nothing was asked or changed\.$/,
    );
    expect((await tool.run({ key: 'HBR-14', title: 'x' })).text).toBe(
      "Only this space's ticket (HBR-12) can be changed from here, not HBR-14.",
    );
    expect(asked).toEqual([]);
  });
});
