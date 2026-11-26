import { git } from '@strukt/git';
import { clonefile } from '@strukt/native-darwin';
import { openDatabase, spaces, type Database } from '@strukt/db';
import { eq } from '@strukt/db';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { describeTrackerContract } from '@strukt/providers/contract';
import { createFakeTracker, type FakeTracker } from '@strukt/providers/testing';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore, routeItem, suggestStatus, type Core } from '../src';

let tmp: string;
let repo: string;
let database: Database;
let core: Core;
let projectId: string;
let linear: FakeTracker;
let other: FakeTracker;
let firstPrompt: ReturnType<typeof vi.fn<(spaceId: string, text: string) => Promise<unknown>>>;
const ident = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};

// The acceptance's "fake second tracker" passes the same contract as every tracker.
describeTrackerContract(
  'The second tracker used below',
  () => ({
    provider: createFakeTracker({ id: 'other', items: [{ key: 'SUP-3', title: 'Typo', status: 'st-todo' }] }),
  }),
  { key: 'SUP-3', moveTo: 'st-progress' },
);

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'strukt-work-')));
  repo = path.join(tmp, 'harbor');
  await git(['init', '-q', '-b', 'main', repo], { cwd: tmp });
  await writeFile(path.join(repo, 'package.json'), JSON.stringify({ name: 'harbor' }));
  await git(['add', '.'], { cwd: repo, env: ident });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ident });
  database = openDatabase({ file: ':memory:' });
  linear = createFakeTracker({
    id: 'linear',
    displayName: 'Linear',
    items: [
      {
        key: 'HBR-12',
        title: 'Rate limit the export endpoint',
        status: 'st-todo',
        estimate: 3,
        priority: { level: 'high', name: 'High' },
        description: 'Ten a minute.',
        comments: [{ author: 'Sam', body: 'Per API key, not per IP.' }],
      },
      {
        key: 'HBR-14',
        title: 'Waitlist export as CSV',
        status: 'st-todo',
        estimate: 5,
        blockedBy: ['HBR-12'],
      },
      {
        key: 'HBR-15',
        title: 'Old and finished',
        status: 'st-done',
        updatedAt: new Date(Date.now() - 30 * 86_400_000),
      },
    ],
  });
  other = createFakeTracker({
    id: 'other',
    displayName: 'Other',
    items: [{ key: 'SUP-3', title: 'Typo in the invite email', status: 'st-todo' }],
  });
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
    .register({ kind: 'tracker', id: 'other', displayName: 'Other', auth: 'none', tested: false }, other);
  firstPrompt = vi.fn<(spaceId: string, text: string) => Promise<unknown>>().mockResolvedValue(undefined);
  core = createCore(database, {
    providers,
    secrets: memorySecretStore(),
    dataDir: path.join(tmp, 'data'),
    spaces: { root: path.join(tmp, 'spaces'), clone: clonefile, runCommand: async () => {}, firstPrompt },
  });
  const [project] = await core.projects.add({ repoPath: repo });
  projectId = project!.id;
});
afterEach(async () => {
  await core.shutdown();
  database.close();
  await rm(tmp, { recursive: true, force: true });
});

const connectBoth = async () => {
  await core.integrations.connect({ providerId: 'linear', secret: 'lin_api_testkey' });
  await core.integrations.connect({ providerId: 'other', method: 'none' });
};
const column = (id: string) => core.work.board().cards.find((c) => c.id === id || c.key === id)?.column;
const setSpace = (id: string, status: 'in_review' | 'done' | 'working') =>
  database.db.update(spaces).set({ status }).where(eq(spaces.id, id)).run();

describe('integrations', () => {
  it('connects with OAuth in the browser through the provider, and signs out on disconnect', async () => {
    const tracker = createFakeTracker({ id: 'linear' });
    const calls: string[] = [];
    let signedIn = false;
    Object.assign(tracker, {
      oauth: {
        signIn: async ({
          clientId,
          openUrl,
        }: {
          clientId?: string;
          openUrl: (u: string) => Promise<void>;
        }) => {
          await openUrl(`https://linear.app/oauth/authorize?client_id=${clientId}`);
          signedIn = true;
        },
        signOut: async () => {
          calls.push('signOut');
          signedIn = false;
        },
        configured: () => true,
      },
    });
    const opened: string[] = [];
    const c = createCore(database, {
      providers: new ProviderRegistry().register(
        {
          kind: 'tracker',
          id: 'linear',
          displayName: 'Linear',
          auth: 'api_key',
          authMethods: ['api_key', 'oauth'],
          secret: 'linear.apiKey',
          tested: true,
        },
        tracker,
      ),
      secrets: memorySecretStore(),
      openUrl: async (u) => void opened.push(u),
    });
    await c.integrations.connect({ providerId: 'linear', method: 'oauth', clientId: 'client_abc12345' });
    expect(opened).toEqual(['https://linear.app/oauth/authorize?client_id=client_abc12345']);
    expect(signedIn).toBe(true);
    expect(c.integrations.get('linear')).toMatchObject({ state: 'connected', oauthReady: true });
    await c.integrations.disconnect({ providerId: 'linear' });
    expect(calls).toEqual(['signOut']);
    // Without a browser to open, OAuth isn't offered.
    const d = createCore(database, {
      providers: new ProviderRegistry().register(
        {
          kind: 'tracker',
          id: 'linear',
          displayName: 'Linear',
          auth: 'api_key',
          authMethods: ['api_key', 'oauth'],
          tested: true,
        },
        tracker,
      ),
    });
    await expect(d.integrations.connect({ providerId: 'linear', method: 'oauth' })).rejects.toThrow(
      /browser/,
    );
    await c.shutdown();
    await d.shutdown();
  });

  it('shows the sign-in link while a browser sign-in waits, and says when the browser didn’t open', async () => {
    const tracker = createFakeTracker({ id: 'linear' });
    let finish!: () => void;
    const done = new Promise<void>((r) => (finish = r));
    Object.assign(tracker, {
      oauth: {
        signIn: async (o: { openUrl: (u: string) => Promise<void>; onUrl?: (u: string) => void }) => {
          const url = 'https://linear.app/oauth/authorize?client_id=client_abc12345&state=s';
          o.onUrl?.(url);
          await o.openUrl(url).catch(() => {});
          await done;
        },
        signOut: async () => {},
        configured: () => true,
      },
    });
    const c = createCore(database, {
      providers: new ProviderRegistry().register(
        {
          kind: 'tracker',
          id: 'linear',
          displayName: 'Linear',
          auth: 'api_key',
          authMethods: ['api_key', 'oauth'],
          tested: true,
        },
        tracker,
      ),
      secrets: memorySecretStore(),
      openUrl: async () => Promise.reject(new Error('open failed')),
    });
    expect(c.integrations.signInLink({ providerId: 'linear' })).toEqual({
      waiting: false,
      url: null,
      browserOpened: null,
    });
    const connecting = c.integrations.connect({ providerId: 'linear', method: 'oauth' });
    await new Promise((r) => setTimeout(r, 5));
    expect(c.integrations.signInLink({ providerId: 'linear' })).toEqual({
      waiting: true,
      url: 'https://linear.app/oauth/authorize?client_id=client_abc12345&state=s',
      browserOpened: false,
    });
    finish();
    await connecting;
    expect(c.integrations.signInLink({ providerId: 'linear' }).waiting).toBe(false);
    await c.shutdown();
  });

  it('connects with a key it checks, and a key that fails is forgotten', async () => {
    const secrets = memorySecretStore();
    const failing = createFakeTracker({ id: 'linear' });
    failing.whoami = async () => {
      throw new Error('bad key');
    };
    const c = createCore(database, {
      providers: new ProviderRegistry().register(
        {
          kind: 'tracker',
          id: 'linear',
          displayName: 'Linear',
          auth: 'api_key',
          secret: 'linear.apiKey',
          tested: true,
        },
        failing,
      ),
      secrets,
    });
    await expect(c.integrations.connect({ providerId: 'linear', secret: 'lin_api_wrong1' })).rejects.toThrow(
      'bad key',
    );
    expect(await secrets.get('linear.apiKey')).toBeUndefined();
    expect(c.integrations.get('linear').state).toBe('not_connected');
    await c.shutdown();

    await core.integrations.connect({ providerId: 'linear', secret: 'lin_api_testkey' });
    expect(core.integrations.get('linear')).toMatchObject({
      state: 'connected',
      account: 'you@fake.invalid',
    });
    const rows = database.sqlite.prepare('select * from integrations').all();
    expect(JSON.stringify(rows)).not.toContain('lin_api_testkey');
    await core.integrations.disconnect({ providerId: 'linear' });
    expect(core.integrations.get('linear').state).toBe('not_connected');
  });
});

describe('checking a tracker from the engine', () => {
  it('runs the contract on a connected tracker and refuses one that is not connected', async () => {
    await expect(
      core.integrations.checkTracker({ providerId: 'linear', key: 'HBR-12', confirmed: true }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await connectBoth();
    await expect(
      core.integrations.checkTracker({ providerId: 'linear', key: 'not a key', confirmed: true }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const result = await core.integrations.checkTracker({
      providerId: 'linear',
      key: 'HBR-12',
      confirmed: true,
    });
    expect(result.steps.filter((s) => s.status === 'failed')).toEqual([]);
    expect(result).toMatchObject({ provider: 'linear', key: 'HBR-12', passed: true });
    const reads = await core.integrations.checkTracker({
      providerId: 'linear',
      key: 'HBR-12',
      confirmed: true,
      readOnly: true,
    });
    expect(reads.steps.filter((s) => s.status === 'skipped')).toHaveLength(5);
    expect(reads).toMatchObject({ passed: true, undone: [] });
  });
});

describe('Work with no tracker connected', () => {
  it('is a queue of briefs, and a brief starts a space whose first prompt is the brief', async () => {
    expect(core.work.board().cards).toEqual([]);
    const brief = core.queue.addBrief({
      title: 'Pricing toggle',
      projectId,
      instructions: 'Monthly and yearly.',
    });
    expect(core.work.board().cards).toMatchObject([
      { id: brief.id, column: 'next', status: 'Brief', position: 0 },
    ]);
    const space = await core.queue.startNext();
    expect(space).toMatchObject({ title: 'Pricing toggle', ticket: null });
    await core.spaces.settled(space!.id);
    expect(firstPrompt).toHaveBeenCalledWith(space!.id, 'Monthly and yearly.');
    expect(core.queue.get(brief.id)).toMatchObject({ status: 'started', spaceId: space!.id });
    expect(column(`space:${space!.id}`)).toBe('progress');
    expect(await core.queue.startNext()).toBeNull();
  });

  it('shows each started space once, in In progress and never in the queue', async () => {
    const a = core.queue.addBrief({ title: 'Changelog page', projectId, instructions: 'For 0.9.' });
    const b = core.queue.addBrief({ title: 'Skills page', projectId, instructions: 'Document it.' });
    const s1 = await core.queue.startNow({ itemId: a.id });
    const s2 = await core.queue.startNow({ itemId: b.id });
    await core.spaces.settled(s1.id);
    await core.spaces.settled(s2.id);
    const cards = core.work.board().cards;
    const progress = cards.filter((c) => c.column === 'progress');
    expect(progress.map((c) => c.spaceId).sort()).toEqual([s1.id, s2.id].sort());
    expect(cards.filter((c) => c.column === 'next')).toEqual([]);
    // One card per space: the started queue item is that card, not a second one.
    expect(new Set(cards.map((c) => c.spaceId)).size).toBe(cards.length);
  });

  it('starts an item once when Start now is pressed twice or races the queue', async () => {
    const item = core.queue.addBrief({ title: 'Once only', projectId, instructions: 'One space.' });
    const results = await Promise.allSettled([
      core.queue.startNow({ itemId: item.id }),
      core.queue.startNow({ itemId: item.id }),
      core.queue.startNext(),
    ]);
    const started = results.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : []));
    expect(started).toHaveLength(1);
    await core.spaces.settled(started[0]!.id);
    expect(core.spaces.list().filter((s) => s.title === 'Once only')).toHaveLength(1);
    expect(core.queue.get(item.id)).toMatchObject({ status: 'started', spaceId: started[0]!.id });
  });

  it('starts the space with the approval level the item carries', async () => {
    core.settings.set({ key: 'spaces.autonomy', value: 'light', scope: { scope: 'project', id: projectId } });
    const full = core.queue.addBrief({ title: 'Run it all', projectId, autonomy: 'full' });
    core.queue.addBrief({ title: 'Project default', projectId });
    const first = await core.queue.startNext();
    expect(first).toMatchObject({ title: 'Run it all', autonomy: 'full' });
    await core.spaces.settled(first!.id);
    expect(core.queue.get(full.id).autonomy).toBe('full');
    const second = await core.queue.startNext();
    expect(second).toMatchObject({ title: 'Project default', autonomy: 'light' });
    await core.spaces.settled(second!.id);
    const created = core.events.list({ types: ['space.created'] }).map((e) => e.data.autonomy);
    expect(created).toEqual(expect.arrayContaining(['full', 'light']));
  });

  it("takes a brief's files into the space's notes and lists them in the first prompt", async () => {
    const brief = core.queue.addBrief({ title: 'Match the design', projectId, instructions: 'Like this.' });
    await core.queue.attach({
      itemId: brief.id,
      name: 'design.png',
      data: Buffer.from('png').toString('base64'),
    });
    await core.queue.attach({ itemId: brief.id, name: 'old.txt', data: Buffer.from('x').toString('base64') });
    await core.queue.detach({ itemId: brief.id, name: 'old.txt' });
    expect(core.queue.get(brief.id).attachments.map((a) => a.name)).toEqual(['design.png']);
    const space = await core.queue.startNext();
    const ready = await core.spaces.settled(space!.id);
    expect(firstPrompt).toHaveBeenCalledWith(
      space!.id,
      "Like this.\n\nAttached (in this space's folder):\n- .strukt/local/attachments/design.png",
    );
    expect(
      await readFile(path.join(ready.worktreePath!, '.strukt/local/attachments/design.png'), 'utf8'),
    ).toBe('png');
    await expect(
      core.queue.attach({ itemId: brief.id, name: 'late.png', data: Buffer.from('x').toString('base64') }),
    ).rejects.toThrow(/has started/);
  });

  it('keeps briefs editable and in your order until they start', () => {
    const a = core.queue.addBrief({ title: 'A', projectId });
    const b = core.queue.addBrief({ title: 'B', projectId });
    const c = core.queue.addBrief({ title: 'C', projectId, saveForLater: true });
    core.queue.move({ itemId: b.id, toIndex: 0 });
    expect(
      core.work
        .board()
        .cards.filter((x) => x.column === 'next')
        .map((x) => x.title),
    ).toEqual(['B', 'A']);
    expect(column(c.id)).toBe('todo');
    core.queue.queueAgain({ itemId: c.id });
    core.queue.move({ itemId: c.id, toIndex: 1 });
    expect(
      core.work
        .board()
        .cards.filter((x) => x.column === 'next')
        .map((x) => x.title),
    ).toEqual(['B', 'C', 'A']);
    expect(
      core.queue.update({ itemId: a.id, title: 'A, renamed', instructions: 'Do it.', runMode: 'fast' }),
    ).toMatchObject({
      title: 'A, renamed',
      runMode: 'fast',
    });
    expect(() =>
      core.queue.update({ itemId: a.id, dependsOn: [{ itemId: a.id, policy: 'merged' }] }),
    ).toThrow(/itself/);
    core.queue.update({ itemId: a.id, dependsOn: [{ itemId: b.id, policy: 'merged' }] });
    expect(() =>
      core.queue.update({ itemId: b.id, dependsOn: [{ itemId: a.id, policy: 'merged' }] }),
    ).toThrow(/loop/);
    core.queue.remove({ itemId: c.id });
    expect(column(c.id)).toBeUndefined();
  });
});

describe('Work across trackers', () => {
  it('merges two trackers into one board, and a failed fetch keeps the last list', async () => {
    await connectBoth();
    expect(await core.work.sync()).toEqual([
      { provider: 'linear', ok: true, count: 3 },
      { provider: 'other', ok: true, count: 1 },
    ]);
    const board = core.work.board();
    expect(board.cards.map((c) => `${c.provider}:${c.key}:${c.column}`)).toEqual(
      expect.arrayContaining(['linear:HBR-12:todo', 'linear:HBR-14:todo', 'other:SUP-3:todo']),
    );
    // Finished a month ago: not on the board.
    expect(board.cards.some((c) => c.key === 'HBR-15')).toBe(false);
    expect(board.counts).toMatchObject({ linear: 2, other: 1 });
    expect(board.sources.map((s) => s.provider)).toEqual(['linear', 'other']);
    // Routed to the only project.
    expect(board.cards.every((c) => c.projectId === projectId)).toBe(true);
    expect(core.work.board({ provider: 'other' }).cards.map((c) => c.key)).toEqual(['SUP-3']);
    // The tracker's priority reaches the board, and items without one say so.
    expect(board.cards.find((c) => c.key === 'HBR-12')!.priority).toEqual({ level: 'high', name: 'High' });
    expect(board.cards.find((c) => c.key === 'HBR-14')!.priority).toBeNull();
    expect(board.cards.find((c) => c.key === 'HBR-14')!.blockedBy).toEqual([
      { key: 'HBR-12', title: 'Rate limit the export endpoint' },
    ]);

    other.failNext('Other is down');
    const results = await core.work.sync();
    expect(results[1]).toEqual({ provider: 'other', ok: false, error: 'Other is down' });
    expect(core.work.board().cards.some((c) => c.key === 'SUP-3')).toBe(true);
    expect(core.work.sources()[1]).toMatchObject({ error: 'Other is down', count: 1 });

    // An empty answer clears the list.
    other.items.splice(0);
    await core.work.sync();
    expect(core.work.board().cards.some((c) => c.key === 'SUP-3')).toBe(false);

    // Disconnected trackers leave the board.
    await core.integrations.disconnect({ providerId: 'linear' });
    expect(core.work.board().cards).toEqual([]);
  });

  it('starts a dependent item only after the first is ready for review, stacked on its branch', async () => {
    await connectBoth();
    await core.work.sync();
    const first = core.queue.addWorkItem({ workItemId: 'linear:HBR-12' });
    const second = core.queue.addWorkItem({
      workItemId: 'linear:HBR-14',
      dependsOn: [{ itemId: 'linear:HBR-12', policy: 'ready_for_review' }],
      runMode: 'fast',
    });
    const s1 = await core.queue.startNext();
    expect(s1).toMatchObject({ ticket: { key: 'HBR-12' }, base: 'main' });
    await core.spaces.settled(s1!.id);
    expect(firstPrompt.mock.calls[0]![1]).toContain('HBR-12: Rate limit the export endpoint');
    expect(firstPrompt.mock.calls[0]![1]).toContain('Ten a minute.');
    // The agent sees the ticket's priority and its comments.
    expect(firstPrompt.mock.calls[0]![1]).toContain('Priority: High');
    expect(firstPrompt.mock.calls[0]![1]).toContain(
      'Comments on the ticket:\n- Sam: Per API key, not per IP.',
    );
    // HBR-14 waits (and uses no slot) while HBR-12 is working.
    expect(core.queue.next()).toMatchObject({ itemId: null });
    expect(await core.queue.startNext()).toBeNull();
    expect(core.work.board().cards.find((c) => c.id === second.id)).toMatchObject({
      column: 'next',
      waitingOn: [{ ref: 'linear:HBR-12', label: 'HBR-12', when: 'ready_for_review' }],
    });
    setSpace(s1!.id, 'in_review');
    const s2 = await core.queue.startNext();
    expect(s2).toMatchObject({ stackedOn: s1!.id, base: s1!.branch, runMode: 'fast' });
    expect(database.db.select().from(spaces).where(eq(spaces.id, s2!.id)).get()!.runMode).toBe('fast');
    expect(core.queue.get(first.id).status).toBe('started');
    expect(column('HBR-12')).toBe('review');
  });

  it('moves an item to started when its space starts, the one move made without asking', async () => {
    await connectBoth();
    await core.work.sync();
    const space = await core.queue.startWorkItem({ workItemId: 'linear:HBR-12' });
    await core.spaces.settled(space.id);
    for (let i = 0; i < 100 && !linear.calls.some((c) => c.startsWith('setStatus')); i++)
      await new Promise((r) => setTimeout(r, 5));
    expect(linear.calls.filter((c) => c.startsWith('setStatus'))).toEqual(['setStatus HBR-12 st-progress']);
    expect(core.work.board().cards.find((c) => c.key === 'HBR-12')).toMatchObject({
      statusType: 'started',
      suggestion: null,
    });
    // Off: nothing moves on its own, and with suggestions off the card suggests nothing either.
    core.settings.set({ key: 'work.moveStarted', value: false });
    expect(await core.work.moveStarted('linear:HBR-14')).toBeNull();
    core.settings.set({ key: 'work.suggestMoves', value: false });
    setSpace(space.id, 'in_review');
    expect(core.work.board().cards.find((c) => c.key === 'HBR-12')!.suggestion).toBeNull();
  });

  it('shows an item in Todo again when its space is archived, while it is still yours', async () => {
    await connectBoth();
    await core.work.sync();
    const space = await core.queue.startWorkItem({ workItemId: 'linear:HBR-12' });
    await core.spaces.settled(space.id);
    expect(core.work.board().cards.find((c) => c.key === 'HBR-12')).toMatchObject({ spaceId: space.id });
    await core.spaces.archive({ spaceId: space.id });
    expect(core.work.board().cards.find((c) => c.key === 'HBR-12')).toMatchObject({
      column: 'todo',
      spaceId: null,
      workItemId: 'linear:HBR-12',
    });
  });

  it('suggests status moves, moves only after you confirm, and checks the tracker took it', async () => {
    await connectBoth();
    await core.work.sync();
    core.settings.set({ key: 'work.moveStarted', value: false });
    const space = await core.queue.startWorkItem({ workItemId: 'linear:HBR-12' });
    await core.spaces.settled(space.id);
    setSpace(space.id, 'working');
    const card = () => core.work.board().cards.find((c) => c.key === 'HBR-12')!;
    expect(card().suggestion).toMatchObject({
      statusId: 'st-progress',
      name: 'In Progress',
      type: 'started',
    });
    expect(linear.calls.filter((c) => c.startsWith('setStatus'))).toEqual([]);
    await core.work.moveStatus({ workItemId: 'linear:HBR-12', statusId: 'st-progress' });
    expect(card()).toMatchObject({ statusType: 'started', suggestion: null });
    setSpace(space.id, 'in_review');
    expect(card().suggestion).toMatchObject({ statusId: 'st-review' });

    const stubborn = createFakeTracker({ id: 'linear', ignoreMoves: true, items: linear.items });
    const registry = new ProviderRegistry().register(
      { kind: 'tracker', id: 'linear', displayName: 'Linear', auth: 'none', tested: true },
      stubborn,
    );
    const c2 = createCore(database, { providers: registry });
    await expect(
      c2.work.moveStatus({ workItemId: 'linear:HBR-12', statusId: 'st-review' }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('still shows HBR-12 as In Progress'),
    });
    await c2.shutdown();
  });

  it('puts an item that came back after the work was done in Todo, and starts iteration 2 in the same space', async () => {
    await connectBoth();
    await core.work.sync();
    const send = vi.spyOn(core.ai.runtime, 'send').mockResolvedValue(undefined as never);
    const space = await core.queue.startWorkItem({ workItemId: 'linear:HBR-12' });
    await core.spaces.settled(space.id);
    linear.items[0]!.status = 'st-done';
    setSpace(space.id, 'done');
    await core.work.sync();
    expect(column('HBR-12')).toBe('done');
    linear.items[0]!.status = 'st-todo';
    linear.items[0]!.comments = [{ author: 'Lead', body: 'The limit resets too early.' }];
    await core.work.sync();
    expect(core.work.board().cards.find((c) => c.key === 'HBR-12')).toMatchObject({
      column: 'todo',
      cameBack: true,
      spaceId: space.id,
      iteration: 1,
    });
    const next = await core.work.startIteration({ workItemId: 'linear:HBR-12' });
    expect(next).toMatchObject({ id: space.id, iteration: 2 });
    expect(send.mock.calls[0]![1].text).toContain('came back as Todo. This is iteration 2');
    await expect(core.work.startIteration({ workItemId: 'linear:HBR-12' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('starts from the queue in order, through the admission check', async () => {
    const held: string[] = [];
    const c = createCore(database, {
      queueAdmission: (item) => {
        held.push(item.title);
        return { admit: false, reason: 'Needs 45% free memory' };
      },
    });
    c.queue.addBrief({ title: 'Later', projectId });
    expect(c.queue.next()).toEqual({ itemId: null, heldBy: 'Needs 45% free memory', stackOn: null });
    expect(await c.queue.startNext()).toBeNull();
    expect(held).toEqual(['Later', 'Later']);
    c.settings.set({ key: 'queue.paused', value: true });
    expect(c.queue.next().heldBy).toBe('The queue is paused');
    await c.shutdown();
  });
});

describe('routing and suggestions', () => {
  const projects = [
    {
      id: 'web',
      trackers: [{ integrationId: 'linear', keyPrefixes: ['HBR'], matchWords: ['pricing', 'landing'] }],
    },
    {
      id: 'api',
      trackers: [{ integrationId: 'linear', keyPrefixes: ['HBR'], matchWords: ['endpoint', 'export'] }],
    },
    { id: 'docs', trackers: [{ integrationId: 'linear', keyPrefixes: ['DOC'], matchWords: [] }] },
  ];
  it('routes by key prefix, then matching words', () => {
    expect(routeItem({ provider: 'linear', key: 'DOC-1', title: 'x' }, projects)).toBe('docs');
    expect(
      routeItem({ provider: 'linear', key: 'HBR-1', title: 'Rate limit the export endpoint' }, projects),
    ).toBe('api');
    expect(routeItem({ provider: 'linear', key: 'HBR-2', title: 'Pricing toggle' }, projects)).toBe('web');
    expect(routeItem({ provider: 'linear', key: 'ZZZ-2', title: 'Nothing matches' }, projects)).toBeNull();
  });

  const statuses = [
    { id: 'p', name: 'In Progress', type: 'started' as const },
    { id: 'r', name: 'Code review', type: 'review' as const },
    { id: 'q', name: 'QA', type: 'review' as const },
    { id: 'd', name: 'Done', type: 'done' as const },
  ];
  const item = (statusType: 'todo' | 'started' | 'review' | 'done', statusName = 'x', statusId = 'x') => ({
    statusType,
    statusName,
    statusId,
  });
  it('only moves forward, leaves done and QA items alone, and skips paused work', () => {
    expect(suggestStatus(item('todo'), { status: 'working' }, statuses)?.statusId).toBe('p');
    expect(suggestStatus(item('started'), { status: 'in_review' }, statuses)?.statusId).toBe('r');
    expect(
      suggestStatus(item('started'), { status: 'in_review' }, statuses, { review: 'QA' })?.statusId,
    ).toBe('q');
    expect(suggestStatus(item('review'), { status: 'working' }, statuses)).toBeNull();
    expect(suggestStatus(item('review', 'QA'), { status: 'done' }, statuses)).toBeNull();
    expect(suggestStatus(item('done'), { status: 'in_review' }, statuses)).toBeNull();
    expect(suggestStatus(item('todo'), { status: 'paused' }, statuses)).toBeNull();
    expect(suggestStatus(item('todo'), { status: 'blocked' }, statuses)).toBeNull();
    expect(suggestStatus(item('todo'), null, statuses)).toBeNull();
  });
});

describe('newly assigned items (D34.3)', () => {
  it('records work.item_assigned for items that are new after the first sync', async () => {
    await connectBoth();
    await core.work.sync();
    const assigned = () =>
      database.events.list({ types: ['work.item_assigned'] }).map((e) => (e.data as { key: string }).key);
    // The first sync lists what was already yours: no news.
    expect(assigned()).toEqual([]);
    linear.items.push({ key: 'HBR-20', title: 'New one', status: 'st-todo' });
    await core.work.sync();
    expect(assigned()).toEqual(['HBR-20']);
    await core.work.sync();
    expect(assigned()).toEqual(['HBR-20']);
  });
});
