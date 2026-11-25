/** The space's status line (D34.2): kept short, set by the agent's tool or by you. */
import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeProvider, type FakeProvider } from '@strukt/providers/testing';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanStatusLine,
  createCore,
  STATUS_LINE_INSTRUCTIONS,
  STATUS_LINE_TOOL,
  statusLineTool,
  type Core,
} from '../src';

let tmp: string;
let database: Database;
let core: Core;
let fake: FakeProvider;
let spaceId: string;

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-status-line-'));
  database = openDatabase({ file: ':memory:' });
  fake = createFakeProvider();
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    fake,
  );
  core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } } });
  const projectId = core.projects.create({ repoPath: tmp, name: 'web' }).id;
  spaceId = core.spaces.create({
    projectId,
    title: 'cart',
    branch: 'cart',
    base: 'main',
    worktreePath: tmp,
  }).id;
});
afterEach(async () => {
  await core?.shutdown();
  database?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('cleanStatusLine', () => {
  it('keeps one line with single spaces, and clears on empty text', () => {
    expect(cleanStatusLine('  Fixing\n the   cart\ttest  ')).toBe('Fixing the cart test');
    expect(cleanStatusLine('   \n ')).toBeNull();
  });

  it('cuts long text to 80 characters', () => {
    const line = cleanStatusLine('word '.repeat(40))!;
    expect(line.length).toBeLessThanOrEqual(80);
    expect(line.endsWith('…')).toBe(true);
  });
});

describe('setStatusLine', () => {
  it('stores the line with who set it, records an event and leaves the list order alone', () => {
    const before = core.spaces.get(spaceId);
    const after = core.spaces.setStatusLine({ spaceId, text: 'Writing the totals test' }, 'agent');
    expect(after).toMatchObject({
      statusLine: 'Writing the totals test',
      statusLineBy: 'agent',
      updatedAt: before.updatedAt,
    });
    expect(after.statusLineAt).toBeGreaterThan(0);
    expect(core.spaces.list().find((s) => s.id === spaceId)?.statusLine).toBe('Writing the totals test');
    // The same line again records nothing new.
    core.spaces.setStatusLine({ spaceId, text: 'Writing the totals test' }, 'agent');
    core.spaces.setStatusLine({ spaceId, text: '' });
    const events = database.events
      .list({ subjectId: spaceId })
      .filter((e) => e.type === 'space.status_line_changed');
    expect(events.map((e) => e.data)).toEqual([
      { text: 'Writing the totals test', by: 'agent' },
      { text: null, by: 'you' },
    ]);
    expect(core.spaces.get(spaceId)).toMatchObject({
      statusLine: null,
      statusLineAt: null,
      statusLineBy: null,
    });
    expect(() => core.spaces.setStatusLine({ spaceId: 'spc_nope', text: 'x' })).toThrow(/No space/);
  });
});

describe('the set_status_line tool', () => {
  it("sets the space's line as the agent's", async () => {
    const tool = statusLineTool(spaceId, (input, by) => core.spaces.setStatusLine(input, by));
    expect(tool.name).toBe(STATUS_LINE_TOOL);
    expect(await tool.run({ text: 'Waiting for your answer' })).toEqual({
      text: 'Status line set: Waiting for your answer',
    });
    expect(core.spaces.get(spaceId)).toMatchObject({
      statusLine: 'Waiting for your answer',
      statusLineBy: 'agent',
    });
    expect((await tool.run({ nope: 1 })).isError).toBe(true);
    expect(await tool.run({ text: '' })).toEqual({ text: 'Status line cleared.' });
  });

  it('comes with working sessions, and their instructions say to keep it current', async () => {
    await core.ai.send({ spaceId, text: 'hello' });
    const deadline = Date.now() + 3000;
    while (!fake.started[0] && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    const started = fake.started[0]!;
    expect(started.hostTools?.tools.map((t) => t.name)).toContain(STATUS_LINE_TOOL);
    expect(started.instructions).toContain(STATUS_LINE_INSTRUCTIONS);
  });
});
