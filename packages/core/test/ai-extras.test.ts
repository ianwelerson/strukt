/**
 * D5.7: Ask tabs, slash commands, attachments and @mentions, Take over, Fast mode's wrap-up
 * card, Decide for me, and messages between spaces.
 */
import { eq, openDatabase, spaces, type Database } from '@strukt/db';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeProvider, type FakeProvider } from '@strukt/providers/testing';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  autoMayAnswer,
  createCommands,
  createCore,
  fillArguments,
  isAttachmentPath,
  MAX_ASK_TABS,
  PUSH_TOOL_NAMES,
  safeFileName,
  struktCommandText,
  type Core,
} from '../src';

let tmp: string;
let database: Database;
let core: Core;
let fake: FakeProvider;
let spaceId: string;
let otherId: string;
let projectId: string;

async function waitFor<T>(fn: () => T | undefined | false, ms = 3000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function setup(options: { commands?: string[]; commandDirs?: string[] } = {}) {
  database = openDatabase({ file: ':memory:' });
  fake = createFakeProvider(options.commands ? { commands: options.commands } : {});
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    fake,
  );
  core = createCore(database, {
    ai: { registry, runtime: { idleCloseMs: 0 } },
    commandDirs: options.commandDirs ?? [],
  });
  projectId = core.projects.create({ repoPath: tmp, name: 'web' }).id;
  spaceId = core.spaces.create({
    projectId,
    title: 'Yearly price',
    branch: 'yearly',
    base: 'main',
    worktreePath: tmp,
  }).id;
  otherId = core.spaces.create({
    projectId,
    title: 'Pricing toggle',
    branch: 'toggle',
    base: 'main',
    worktreePath: path.join(tmp, 'other'),
  }).id;
}

const idle = (id = spaceId) => waitFor(() => core.ai.timeline({ spaceId: id }).live.status === 'idle');
const all = () => [...fake.sessions.values()];
const lastReceived = () => all().at(-1)!.received.at(-1)!.text;

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-d57-'));
  await mkdir(path.join(tmp, 'other'));
});
afterEach(async () => {
  await core?.shutdown();
  database?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('Ask tabs', () => {
  it('needs a conversation to branch from', () => {
    setup();
    expect(() => core.ai.askTabs.open({ spaceId })).toThrow(/Send the first message/);
  });

  it('answers in a read-only fork and never touches the space session', async () => {
    setup();
    await core.ai.send({ spaceId, text: 'Show the per-month price' });
    await idle();
    const main = all()[0]!;
    const before = main.received.length;
    const tab = core.ai.askTabs.open({ spaceId });
    expect(tab.title).toBe('Ask');
    const r = core.ai.askTabs.ask({ tabId: tab.id, text: 'Why PriceTag?' });
    expect(r.ask?.status).toBe('running');
    const done = await waitFor(() => {
      const t = core.ai.askTabs.list({ spaceId })[0]!;
      return !t.busy && t.asks[0]?.status === 'done' ? t : undefined;
    });
    expect(done.asks[0]!.answer).toContain('Why PriceTag?');
    const fork = all().at(-1)!;
    expect(fork.readOnly).toBe(true);
    expect(fork.forkedFrom).toBe(main.id);
    expect(main.received).toHaveLength(before);
    // The next question forks the tab's own last session, which knows the first one.
    core.ai.askTabs.ask({ tabId: tab.id, text: 'And the rounding?' });
    await waitFor(() => core.ai.askTabs.list({ spaceId })[0]!.asks[1]?.status === 'done');
    expect(all().at(-1)!.forkedFrom).toBe(fork.id);
    // Questions in tabs aren't questions about the chapter.
    const chapterId = core.ai.listChapters(spaceId)[0]!.id;
    expect(core.ai.chapters.asks({ chapterId })).toEqual([]);
  });

  it('holds up to four per space, names them and closes them', async () => {
    setup();
    await core.ai.send({ spaceId, text: 'hello' });
    await idle();
    const tabs = Array.from({ length: MAX_ASK_TABS }, () => core.ai.askTabs.open({ spaceId }));
    expect(tabs.map((t) => t.title)).toEqual(['Ask', 'Ask 2', 'Ask 3', 'Ask 4']);
    expect(() => core.ai.askTabs.open({ spaceId })).toThrow(/up to 4/);
    core.ai.askTabs.close({ tabId: tabs[1]!.id });
    expect(core.ai.askTabs.list({ spaceId }).map((t) => t.title)).toEqual(['Ask', 'Ask 3', 'Ask 4']);
    expect(core.ai.askTabs.open({ spaceId }).title).toBe('Ask 2');
    expect(() => core.ai.askTabs.ask({ tabId: tabs[1]!.id, text: 'x' })).toThrow(/closed/);
  });
});

describe('slash commands', () => {
  it("lists the repo's, yours, Strukt's and the provider's, first match winning", async () => {
    const mine = path.join(tmp, 'mine');
    await mkdir(path.join(tmp, '.claude', 'commands', 'db'), { recursive: true });
    await mkdir(mine);
    await writeFile(
      path.join(tmp, '.claude', 'commands', 'review.md'),
      '---\ndescription: Our review\n---\nReview with our checklist: $ARGUMENTS',
    );
    await writeFile(path.join(tmp, '.claude', 'commands', 'db', 'migrate.md'), 'Run the migration $1');
    await writeFile(path.join(mine, 'review.md'), 'My review');
    await writeFile(path.join(mine, 'standup.md'), '# Standup\nWrite my standup.');
    setup({ commandDirs: [mine], commands: ['compact', 'review', 'cost'] });
    await core.ai.send({ spaceId, text: 'hello' });
    await idle();
    const list = await core.ai.listCommands({ spaceId });
    const by = Object.fromEntries(list.map((c) => [c.name, c]));
    expect(by.review).toMatchObject({ source: 'repo', description: 'Our review' });
    expect(by['db:migrate']).toMatchObject({ source: 'repo' });
    expect(by.standup).toMatchObject({ source: 'user', description: 'Standup' });
    expect(by.outline).toMatchObject({ source: 'strukt' });
    expect(by.compact).toMatchObject({ source: 'provider' });
    expect(list.filter((c) => c.name === 'review')).toHaveLength(1);

    await core.ai.send({ spaceId, text: '/review the pricing page' });
    await idle();
    expect(lastReceived()).toBe('Review with our checklist: the pricing page');
    await core.ai.send({ spaceId, text: '/db:migrate 0042' });
    await idle();
    expect(lastReceived()).toBe('Run the migration 0042');
    // Strukt's own, and the provider's go as written.
    await core.ai.send({ spaceId, text: '/outline dark mode' });
    await idle();
    expect(lastReceived()).toContain('outline how you would do dark mode');
    await core.ai.send({ spaceId, text: '/cost' });
    await idle();
    expect(lastReceived()).toBe('/cost');
    // Not a command: sent as written.
    await core.ai.send({ spaceId, text: '/usr/bin is on the PATH' });
    await idle();
    expect(lastReceived()).toBe('/usr/bin is on the PATH');
  });

  it('fills arguments', () => {
    expect(fillArguments('Do $ARGUMENTS now', 'this')).toBe('Do this now');
    expect(fillArguments('Move $1 to $2', 'a b')).toBe('Move a to b');
    expect(fillArguments('Explain it.', 'the hook')).toBe('Explain it.\n\nthe hook');
    expect(fillArguments('Explain it. $ARGUMENTS', '')).toBe('Explain it.');
    expect(struktCommandText('look-over')).toMatch(/^Look over everything/);
    expect(() => struktCommandText('nope')).toThrow();
  });

  it('reads no folder when a space has none', async () => {
    const commands = createCommands();
    expect((await commands.list(null)).every((c) => c.source === 'strukt')).toBe(true);
    expect(await commands.expand('hello', null)).toEqual({ text: 'hello' });
  });
});

describe('attachments and @mentions', () => {
  it('copies files into .strukt/local/attachments and lists them and mentioned spaces in the message', async () => {
    setup();
    const a = await core.ai.attach({
      spaceId,
      name: '../../shot.png',
      data: Buffer.from('png!').toString('base64'),
    });
    expect(a).toEqual({ path: '.strukt/local/attachments/shot.png', name: 'shot.png', size: 4 });
    const b = await core.ai.attach({ spaceId, name: 'shot.png', data: Buffer.from('2').toString('base64') });
    expect(b.path).toBe('.strukt/local/attachments/shot (2).png');
    expect(await readFile(path.join(tmp, a.path), 'utf8')).toBe('png!');
    await core.ai.send({
      spaceId,
      text: 'Match this',
      attachments: [a.path],
      mentions: [otherId, spaceId],
    });
    await idle();
    const sent = lastReceived();
    expect(sent).toContain('Match this');
    expect(sent).toContain('- .strukt/local/attachments/shot.png');
    expect(sent).toContain('Other spaces mentioned:');
    expect(sent).toContain('- Pricing toggle: branch toggle');
    expect(sent).toContain('no PR yet');
    expect(sent).not.toContain('- Yearly price');
    await expect(core.ai.send({ spaceId, text: 'x', attachments: ['../etc/passwd'] })).rejects.toThrow();
  });

  it('names files safely', () => {
    expect(safeFileName('../a/b/.env')).toBe('env');
    expect(safeFileName('my file (1).PNG')).toBe('my file (1).PNG');
    expect(safeFileName('')).toBe('attachment');
    expect(isAttachmentPath('.strukt/local/attachments/a.png')).toBe(true);
    expect(isAttachmentPath('.strukt/local/attachments/../x')).toBe(false);
    expect(isAttachmentPath('.strukt/local/attachments/sub/x')).toBe(false);
  });
});

describe('Take over', () => {
  it('closes the session, holds messages until you hand it back, then resumes it', async () => {
    setup();
    await core.ai.send({ spaceId, text: 'hello' });
    await idle();
    const session = all()[0]!;
    const r = await core.ai.runtime.takeOver(spaceId);
    expect(r).toEqual({ command: ['fake-agent', '--resume', session.id], cwd: tmp });
    expect(core.ai.timeline({ spaceId }).live).toMatchObject({ takenOver: true, sessionOpen: false });
    const sent = await core.ai.send({ spaceId, text: 'while away' });
    expect(sent.waiting?.text).toBe('while away');
    expect(fake.started).toHaveLength(1);
    await core.ai.runtime.handBack(spaceId);
    await waitFor(() => all()[0]!.received.length === 2);
    await idle();
    expect(fake.started[1]!.resume).toBe(session.id);
    expect(lastReceived()).toBe('while away');
    expect(core.ai.timeline({ spaceId }).live.takenOver).toBe(false);
  });

  it('needs a session and no running turn', async () => {
    setup();
    await expect(core.ai.runtime.takeOver(spaceId)).rejects.toThrow(/no session to take over/);
  });
});

describe('Choose for me', () => {
  it('never answers publishing, deleting, merging or logins', () => {
    const q = (title: string) => ({
      kind: 'question' as const,
      title,
      options: [{ label: 'Yes' }, { label: 'No' }],
      recommended: 0,
    });
    expect(autoMayAnswer(q('Use a Postgres table?'))).toBe(true);
    expect(autoMayAnswer(q('Delete the old migrations?'))).toBe(false);
    expect(autoMayAnswer(q('Merge the PR now?'))).toBe(false);
    expect(autoMayAnswer(q('Publish the entries?'))).toBe(false);
    expect(autoMayAnswer(q('Log in to the CMS?'))).toBe(false);
    expect(autoMayAnswer({ ...q('Use a table?'), recommended: undefined })).toBe(false);
    expect(autoMayAnswer({ ...q('Use a table?'), kind: 'todo' })).toBe(false);
  });

  it('also leaves the other ways of saying it to you (D19.4)', () => {
    const q = (title: string, option = 'Yes', description?: string) => ({
      kind: 'question' as const,
      title,
      options: [{ label: option, ...(description ? { description } : {}) }, { label: 'No' }],
      recommended: 0,
    });
    for (const title of [
      'Unpublish the old package?',
      'Ship it to npm now?',
      'Push this to production?',
      'Re-deploy the preview?',
      'Force-push the branch?',
      'rm the generated folder?',
      'Erase the seed data?',
      'Purge the CDN cache?',
      'Overwrite the existing config?',
      'Authenticate with the CLI?',
      'Enter the 2FA code?',
      'Buy the larger plan?',
      'Start the checkout flow with a real card?',
      'Spend $40 on credits?',
      'Revoke the old key?',
    ])
      expect(autoMayAnswer(q(title)), title).toBe(false);
    // The recommended option's own words count too.
    expect(autoMayAnswer(q('Which way?', 'The quick way', 'Drops the old table first'))).toBe(false);
    expect(autoMayAnswer(q('Which way?', 'Go ahead', 'Merges it after the checks'))).toBe(false);
    for (const title of [
      'Use a Postgres table?',
      'Name the hook useLimits?',
      'Put the tests next to the file?',
    ])
      expect(autoMayAnswer(q(title)), title).toBe(true);
  });

  it('lists what it decided for the wrap-up', () => {
    setup();
    database.db.update(spaces).set({ decideMode: 'auto' }).where(eq(spaces.id, spaceId)).run();
    core.inbox.add({
      kind: 'question',
      spaceId,
      title: 'Store limits where?',
      options: [{ label: 'Postgres' }, { label: 'Redis' }],
      recommended: 0,
    });
    core.inbox.add({
      kind: 'question',
      spaceId,
      title: 'Delete the cache?',
      options: [{ label: 'Yes' }, { label: 'No' }],
      recommended: 0,
    });
    expect(core.inbox.decisions(spaceId)).toEqual(['Store limits where?: Postgres']);
  });
});

describe('a tool server’s questions', () => {
  it('show who asks under the question and are never decided for you', async () => {
    setup();
    database.db.update(spaces).set({ decideMode: 'auto' }).where(eq(spaces.id, spaceId)).run();
    await core.ai.send({ spaceId, text: 'hello' });
    await idle();
    const requirement = fake.started[0]!.toolPermit!;
    const answered = requirement.ask(
      [
        {
          question: 'Target',
          detail: 'deploys: Pick where to deploy.',
          external: true,
          options: [{ label: 'Staging (recommended)' }, { label: 'Production' }],
        },
      ],
      new AbortController().signal,
    );
    const card = await waitFor(() => core.inbox.list({}).find((c) => c.title === 'Target'));
    expect(card).toMatchObject({
      kind: 'question',
      body: 'deploys: Pick where to deploy.',
      recommended: null,
    });
    expect(card.state).toBe('open');
    core.inbox.answer({ cardId: card.id, choice: 1 });
    expect(await answered).toEqual({ Target: 'Production' });
  });
});

describe('Fast mode', () => {
  it("runs what you pick on the wrap-up card with Strukt's commands", async () => {
    setup();
    const cardId = core.workflows.raiseCard(spaceId, 'fast_done', {
      kind: 'fast_done',
      title: 'Done in Fast mode',
      body: 'Skipped.',
      options: ['Run the review', 'Check it works', 'Write the explanation', 'All three', 'None'].map(
        (label) => ({ label }),
      ),
    });
    core.inbox.answer({ cardId, choice: 3 });
    await waitFor(() => all()[0]?.received.length === 1);
    const sent = lastReceived();
    expect(sent).toContain(struktCommandText('look-over'));
    expect(sent).toContain(struktCommandText('try-it'));
    expect(sent).toContain(struktCommandText('walkthrough'));
  });
});

describe('messages between spaces', () => {
  it("sends a space's proposal only after you approve its card", async () => {
    setup();
    const tools = core.messages.hostTools(spaceId);
    const tool = tools.tools[0]!;
    expect(tool.name).toBe('message_space');
    const out = await tool.run({ space: 'Pricing toggle', text: 'PriceTag now takes a period prop.' });
    expect(out.text).toMatch(/once the user approves/);
    const card = core.inbox.list({ spaceId }).find((c) => c.kind === 'space_message')!;
    expect(card).toMatchObject({ title: 'Send a message to Pricing toggle?' });
    expect(fake.sessions.size).toBe(0);
    core.inbox.answer({ cardId: card.id, choice: 0 });
    await waitFor(() => fake.sessions.size === 1);
    await idle(otherId);
    expect(lastReceived()).toBe(
      'A message from the space "Yearly price":\n\nPriceTag now takes a period prop.',
    );
    // A second one you turn down never goes.
    await tool.run({ space: otherId, text: 'Ignore that.' });
    const second = core.inbox.list({ spaceId }).find((c) => c.kind === 'space_message')!;
    core.inbox.answer({ cardId: second.id, choice: 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect(all()[0]!.received).toHaveLength(1);
    expect((await tool.run({ space: 'Nope', text: 'x' })).isError).toBe(true);
    expect((await tool.run({ space: spaceId, text: 'x' })).isError).toBe(true);
  });

  it('sends your own message at once', async () => {
    setup();
    await core.messages.send({ toSpaceId: otherId, text: 'Rebase on main.' });
    await waitFor(() => fake.sessions.size === 1);
    await idle(otherId);
    expect(lastReceived()).toBe('A message from you, sent from another place in Strukt:\n\nRebase on main.');
  });

  it('gives working sessions the tool', async () => {
    setup();
    await core.ai.send({ spaceId, text: 'hello' });
    await idle();
    expect(fake.started[0]!.hostTools?.tools.map((t) => t.name)).toEqual([
      'message_space',
      'set_status_line',
      ...PUSH_TOOL_NAMES,
    ]);
  });
});
