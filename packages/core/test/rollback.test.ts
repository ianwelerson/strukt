import { openDatabase, type Database } from '@strukt/db';
import { git } from '@strukt/git';
import { ProviderRegistry } from '@strukt/providers';
import {
  createFakeProvider,
  FAKE_SUGGESTION,
  type FakeProvider,
  type FakeScript,
} from '@strukt/providers/testing';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, NO_CO_AUTHOR, rollbackOf, type Core } from '../src';

let tmp: string;
let database: Database;
let core: Core;
let fake: FakeProvider;

async function waitFor<T>(fn: () => T | undefined | false, ms = 3000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function setup(script?: FakeScript, capabilities: Parameters<typeof createFakeProvider>[0] = {}) {
  database = openDatabase({ file: ':memory:' });
  fake = createFakeProvider({ ...(script ? { script } : {}), ...capabilities });
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    fake,
  );
  core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } } });
  core.settings.set({ key: 'ai.provider', value: 'fake' });
  const project = core.projects.create({ repoPath: tmp, name: 'web' });
  return core.spaces.create({
    projectId: project.id,
    title: 'Yearly price',
    branch: 'b',
    base: 'main',
    worktreePath: tmp,
  });
}

const timeline = (spaceId: string) => core.ai.timeline({ spaceId });
const idle = (spaceId: string) =>
  waitFor(() => timeline(spaceId).live.status === 'idle' && timeline(spaceId));
const say = async (spaceId: string, text: string) => {
  await core.ai.runtime.send(spaceId, { text });
  return idle(spaceId);
};
const userSeq = (spaceId: string, text: string) =>
  timeline(spaceId).entries.find((e) => e.kind === 'user' && e.text === text)!.seq;

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-rollback-'));
});
afterEach(async () => {
  await core?.shutdown();
  database?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('rollback (D22.1)', () => {
  it('editing message 3 of 5 continues from message 3, and 3 to 5 stay readable as the earlier attempt', async () => {
    const space = setup();
    for (const n of [1, 2, 3, 4, 5]) await say(space.id, `message ${n}`);
    const turns = core.ai.store.chapterTurns(timeline(space.id).chapter!.id);
    expect(turns.every((t) => t.resumePoint?.at)).toBe(true);
    const from = userSeq(space.id, 'message 3');
    const lastBefore = timeline(space.id).entries.at(-1)!.seq;

    await core.ai.editMessage({ spaceId: space.id, seq: from, text: 'message 3, better' });
    const t = await waitFor(() => {
      const now = timeline(space.id);
      return now.live.status === 'idle' && now.entries.at(-1)?.kind === 'assistant' && now;
    });

    // The session continues from the end of turn 2, as a fork.
    const started = fake.started.at(-1)!;
    expect(started).toMatchObject({ resume: turns[1]!.resumePoint!.sessionId, fork: true });
    expect(started.resumeAt).toBe(turns[1]!.resumePoint!.at);
    const forked = [...fake.sessions.values()].at(-1)!;
    expect(forked.history.filter((h) => h.role === 'user').map((h) => h.text)).toEqual([
      'message 1',
      'message 2',
      'message 3, better',
    ]);

    // Messages 3 to 5 are still in the transcript, under the mark that folds them.
    const markEntry = t.entries.find((e) => rollbackOf(e))!;
    expect(rollbackOf(markEntry)).toMatchObject({
      from,
      to: lastBefore,
      turns: turns.slice(2).map((x) => x.id),
      fileCount: 0,
    });
    expect(t.entries.filter((e) => e.kind === 'user').map((e) => e.text)).toEqual([
      'message 1',
      'message 2',
      'message 3',
      'message 4',
      'message 5',
      'message 3, better',
    ]);
    expect(t.entries.findIndex((e) => e.text === 'message 3, better')).toBeGreaterThan(
      t.entries.indexOf(markEntry),
    );
    // The fork's own id is the chapter's session now, with nothing left to continue from.
    expect(t.chapter!.canAsk).toBe(true);
    expect(core.ai.store.openChapter(space.id)).toMatchObject({ agentSessionId: forked.id, resumeAt: null });
    expect(database.events.list({ subjectId: space.id }).map((e) => e.type)).toContain('ai.rolled_back');

    // A message of the earlier attempt can't be edited again; one after it can.
    await expect(
      core.ai.editMessage({ spaceId: space.id, seq: userSeq(space.id, 'message 4'), text: 'x' }),
    ).rejects.toThrow(/earlier attempt/);
    await core.ai.editMessage({
      spaceId: space.id,
      seq: userSeq(space.id, 'message 3, better'),
      text: 'message 3, best',
    });
    await waitFor(() => fake.started.length === 3 && fake.sessions.size === 3);
    // Still from the end of turn 2: the folded turns don't count.
    expect(fake.started.at(-1)!.resumeAt).toBe(turns[1]!.resumePoint!.at);
  });

  it('editing the first message starts a fresh session', async () => {
    const space = setup();
    await say(space.id, 'one');
    await say(space.id, 'two');
    await core.ai.editMessage({ spaceId: space.id, seq: userSeq(space.id, 'one'), text: 'uno' });
    await waitFor(() => fake.started.length === 2 && fake.sessions.size === 2);
    const started = fake.started.at(-1)!;
    expect(started.resume).toBeUndefined();
    expect(started.resumeAt).toBeUndefined();
    const session = [...fake.sessions.values()].at(-1)!;
    await waitFor(() => session.history.length >= 2);
    expect(session.history[0]).toEqual({ role: 'user', text: 'uno' });
  });

  it('refuses while a turn runs, for messages sent into a turn, and for agents that can’t go back', async () => {
    let release!: () => void;
    const space = setup(async function* ({ message }) {
      if (message.text === 'wait') await new Promise<void>((r) => (release = r));
      yield { type: 'text', text: 'ok' };
    });
    await say(space.id, 'first');
    await core.ai.runtime.send(space.id, { text: 'wait' });
    await expect(
      core.ai.editMessage({ spaceId: space.id, seq: userSeq(space.id, 'first'), text: 'x' }),
    ).rejects.toThrow(/A turn is running/);
    await waitFor(() => release);
    release();
    await idle(space.id);
    await expect(core.ai.editMessage({ spaceId: space.id, seq: 99_999, text: 'x' })).rejects.toThrow(
      /can’t be edited/,
    );

    await core.shutdown();
    database.close();
    const other = setup(undefined, { capabilities: { rollback: false } });
    await say(other.id, 'hello');
    expect(timeline(other.id).live.capabilities.rollback).toBe(false);
    await expect(
      core.ai.editMessage({ spaceId: other.id, seq: userSeq(other.id, 'hello'), text: 'x' }),
    ).rejects.toThrow(/can't go back/);
  });

  it('keeps the files as they are and reverts the earlier attempt’s changes only when asked', async () => {
    const ident = {
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    };
    const file = path.join(tmp, 'price.ts');
    await git(['init', '-q', '-b', 'main', tmp], { cwd: tmp });
    await writeFile(file, 'const a = 1\nconst b = 2\nconst c = 3\n');
    await git(['add', '.'], { cwd: tmp });
    await git(['commit', '-q', '-m', 'init'], { cwd: tmp, env: ident });
    const space = setup(async function* ({ message, session }) {
      const [, from, to] = /replace (.+)\|(.+)/.exec(message.text) ?? [];
      if (from && to) {
        await writeFile(file, (await readFile(file, 'utf8')).replace(from, to));
        yield { type: 'tool_use', id: `e${session.turns}`, name: 'Edit', input: { file_path: file } };
      }
      yield { type: 'text', text: 'Done.' };
    });
    await say(space.id, 'replace a = 1|a = 10');
    await core.ai.changes.settled(space.id);
    await say(space.id, 'replace b = 2|b = 20');
    await core.ai.changes.settled(space.id);
    await say(space.id, 'replace c = 3|c = 30');
    await core.ai.changes.settled(space.id);

    await core.ai.editMessage({
      spaceId: space.id,
      seq: userSeq(space.id, 'replace b = 2|b = 20'),
      text: 'look only',
    });
    await idle(space.id);
    // Files never roll back by themselves.
    expect(await readFile(file, 'utf8')).toBe('const a = 10\nconst b = 20\nconst c = 30\n');
    const mark = timeline(space.id).entries.find((e) => rollbackOf(e))!;
    expect(rollbackOf(mark)).toMatchObject({ files: ['price.ts'], fileCount: 1 });

    const done = await core.ai.revertAttempt({ spaceId: space.id, seq: mark.seq });
    expect(done).toMatchObject({ reverted: 2, kept: 0, paths: ['price.ts'] });
    expect(done.undoUntil).toBeGreaterThan(Date.now());
    // Turn 1's change stays: it is before the edited message.
    expect(await readFile(file, 'utf8')).toBe('const a = 10\nconst b = 2\nconst c = 3\n');
    const note = timeline(space.id).entries.at(-1)!;
    expect(note).toMatchObject({ kind: 'system', data: { revertedAttempt: mark.seq } });
    expect(note.text).toBe("Reverted the earlier attempt's changes in 1 file.");

    // Undo within 10 s puts the attempt's changes back, and they are the AI's again.
    expect(await core.ai.undoRevertAttempt({ spaceId: space.id, seq: mark.seq })).toEqual({
      restored: ['price.ts'],
      kept: [],
    });
    expect(await readFile(file, 'utf8')).toBe('const a = 10\nconst b = 20\nconst c = 30\n');
    expect(timeline(space.id).entries.at(-1)).toMatchObject({ data: { undidRevert: mark.seq } });
    await expect(core.ai.undoRevertAttempt({ spaceId: space.id, seq: mark.seq })).rejects.toThrow(
      /Undo is over/,
    );
    // Reverting again works from the restored changes.
    expect(await core.ai.revertAttempt({ spaceId: space.id, seq: mark.seq })).toMatchObject({ reverted: 2 });
    expect(await readFile(file, 'utf8')).toBe('const a = 10\nconst b = 2\nconst c = 3\n');
    await expect(core.ai.revertAttempt({ spaceId: space.id, seq: 1 })).rejects.toThrow(/no earlier attempt/);
  });
});

describe('prompt suggestions (D22.4)', () => {
  it('shows the suggested next message between turns, and none while the setting is off', async () => {
    const space = setup();
    const t = await say(space.id, 'hello');
    expect(fake.started[0]!.promptSuggestions).toBe(true);
    expect(t.live.suggestion).toBe(FAKE_SUGGESTION);
    // Never sent by itself: the transcript has only what you sent.
    expect(t.entries.filter((e) => e.kind === 'user').map((e) => e.text)).toEqual(['hello']);
    core.settings.set({ key: 'ai.promptSuggestions', value: false });
    expect(timeline(space.id).live.suggestion).toBeNull();
    core.settings.set({ key: 'ai.promptSuggestions', value: true });
    expect(timeline(space.id).live.suggestion).toBe(FAKE_SUGGESTION);
  });

  it('clears the suggestion when a turn starts, and asks for none with the setting off', async () => {
    let release!: () => void;
    const space = setup(async function* ({ message }) {
      if (message.text === 'wait') await new Promise<void>((r) => (release = r));
      yield { type: 'text', text: 'ok' };
    });
    await say(space.id, 'one');
    expect(timeline(space.id).live.suggestion).toBe(FAKE_SUGGESTION);
    await core.ai.runtime.send(space.id, { text: 'wait' });
    expect(timeline(space.id).live.suggestion).toBeNull();
    await waitFor(() => release);
    release();
    await idle(space.id);

    await core.shutdown();
    database.close();
    const other = setup();
    core.settings.set({ key: 'ai.promptSuggestions', value: false });
    await say(other.id, 'hello');
    expect(fake.started[0]!.promptSuggestions).toBeUndefined();
    expect(timeline(other.id).live.suggestion).toBeNull();
  });
});

describe('co-authoring (ai.coAuthor)', () => {
  it('is off by default: the session says so, and an agent without attribution settings is told', async () => {
    const space = setup();
    await say(space.id, 'hello');
    expect(fake.started[0]!.coAuthor).toBe(false);
    expect(fake.started[0]!.instructions).toContain(NO_CO_AUTHOR);
  });

  it('on for a project, the agent may credit itself', async () => {
    const space = setup();
    core.settings.set({ key: 'ai.coAuthor', value: true });
    await say(space.id, 'hello');
    expect(fake.started[0]!.coAuthor).toBe(true);
    expect(fake.started[0]!.instructions ?? '').not.toContain(NO_CO_AUTHOR);
  });
});
