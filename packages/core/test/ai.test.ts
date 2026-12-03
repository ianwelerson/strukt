import { openDatabase, turns, type Database } from '@strukt/db';
import { git } from '@strukt/git';
import { ProviderRegistry } from '@strukt/providers';
import {
  createFakeProvider,
  createLatch,
  type FakeProvider,
  type FakeScript,
} from '@strukt/providers/testing';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore, turnSummary, type AgentRuntimeOptions, type Core } from '../src';
import { ENGINE_STOPPED_SPACE_TURN, isLostSession, MODEL_CACHE_MS } from '../src/ai/runtime';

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

function setup(script?: FakeScript, runtime: AgentRuntimeOptions = {}) {
  database = openDatabase({ file: ':memory:' });
  fake = createFakeProvider(script ? { script } : {});
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    fake,
  );
  core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0, ...runtime } } });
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

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-ai-'));
});
afterEach(async () => {
  await core?.shutdown();
  database?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('AI runtime', () => {
  it('runs a turn, mirrors it into the transcript and accounts usage and cost', async () => {
    const space = setup();
    await core.ai.runtime.send(space.id, { text: 'Show the yearly price per month' });
    expect(core.spaces.get(space.id).status).toBe('working');
    expect(core.hasActiveWork()).toBe(true);
    const t = await idle(space.id);
    expect(t.entries.map((e) => [e.kind, e.text])).toEqual([
      ['user', 'Show the yearly price per month'],
      ['tool_use', 'Read README.md'],
      ['tool_result', '# README'],
      ['assistant', 'Done: Show the yearly price per month.'],
    ]);
    expect(t.chapter).toMatchObject({
      seq: 1,
      title: 'Yearly price',
      status: 'open',
      turns: 1,
      canAsk: true,
    });
    const [turn] = core.ai.usage({ spaceId: space.id }).turns;
    expect(turn).toMatchObject({ status: 'done', model: 'fake-large' });
    expect(turn!.costUsd).toBeGreaterThan(0);
    expect(Object.keys(turn!.usage)).toEqual(['fake-large']);
    expect(core.spaces.get(space.id).status).toBe('new');
    expect(t.live.context.used).toBeGreaterThan(0);
    expect(t.live.context.window).toBe(200_000);
    const types = database.events.list({ subjectId: space.id }).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['chapter.started', 'ai.turn_started', 'ai.turn_ended']));
  });

  it('asks a provider for its models again after a while, since a key’s models can change', async () => {
    setup();
    let asked = 0;
    const real = fake.models.bind(fake);
    fake.models = async () => {
      asked++;
      return real();
    };
    const t0 = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      await core.ai.runtime.modelsOf(fake);
      await core.ai.runtime.modelsOf(fake);
      expect(asked).toBe(1);
      now.mockReturnValue(t0 + MODEL_CACHE_MS + 1);
      await core.ai.runtime.modelsOf(fake);
      expect(asked).toBe(2);
    } finally {
      now.mockRestore();
    }
  });

  it('keeps the code of an agent error in its timeline entry, so the app offers the right fix', async () => {
    const space = setup(async function* () {
      yield { type: 'error', message: 'Claude didn’t accept the sign-in.', code: 'auth' };
      yield { type: 'error', message: 'Something broke.' };
      yield { type: 'usage_limit', limit: 'rate limit', message: 'Claude is rate limited.' };
    });
    await core.ai.runtime.send(space.id, { text: 'go' });
    const t = await idle(space.id);
    expect(t.entries.filter((e) => e.kind === 'error').map((e) => [e.text, e.data.code])).toEqual([
      ['Claude didn’t accept the sign-in.', 'auth'],
      ['Something broke.', undefined],
      ['Claude is rate limited.', 'rate_limit'],
    ]);
  });

  it('holds a message sent during a turn, lets you take it back, and sends the rest next', async () => {
    const requirement = createLatch();
    const space = setup(async function* ({ message }) {
      if (message.text === 'first') await requirement.wait;
      yield { type: 'text', text: `re: ${message.text}` };
    });
    await core.ai.runtime.send(space.id, { text: 'first' });
    const a = await core.ai.runtime.send(space.id, { text: 'second' });
    const b = await core.ai.runtime.send(space.id, { text: 'third' });
    expect(timeline(space.id).live.waiting.map((w) => w.text)).toEqual(['second', 'third']);
    expect(core.ai.runtime.cancelWaiting(space.id, a.waiting!.id)).toEqual({ text: 'second' });
    expect(() => core.ai.runtime.cancelWaiting(space.id, a.waiting!.id)).toThrow(/already sent/);
    requirement.open();
    await waitFor(() => core.ai.usage({ spaceId: space.id }).turns.length === 2);
    const t = await idle(space.id);
    expect(t.entries.filter((e) => e.kind === 'assistant').map((e) => e.text)).toEqual([
      're: first',
      're: third',
    ]);
    expect(b.waiting).not.toBeNull();
  });

  it('pushes Send now into the running turn', async () => {
    const requirement = createLatch();
    const space = setup(async function* ({ folded }) {
      await requirement.wait;
      yield { type: 'text', text: `folded: ${folded.map((m) => m.text).join(',')}` };
    });
    await core.ai.runtime.send(space.id, { text: 'go' });
    const waiting = await core.ai.runtime.send(space.id, { text: 'also this' });
    core.ai.runtime.sendNow(space.id, waiting.waiting!.id);
    await core.ai.runtime.send(space.id, { text: 'and this', now: true });
    requirement.open();
    const t = await idle(space.id);
    expect(t.entries.find((e) => e.kind === 'assistant')!.text).toBe('folded: also this,and this');
    expect(t.entries.filter((e) => e.kind === 'user' && e.data.now).length).toBe(2);
    expect(core.ai.usage({ spaceId: space.id }).turns).toHaveLength(1);
  });

  it('stops a running turn', async () => {
    const space = setup();
    await core.ai.runtime.send(space.id, { text: 'long job [slow]' });
    await waitFor(() => timeline(space.id).live.activity === 'Read README.md');
    expect(await core.ai.runtime.interrupt(space.id)).toEqual({ stopped: true });
    await idle(space.id);
    expect(core.ai.usage({ spaceId: space.id }).turns[0]!.status).toBe('interrupted');
    expect(await core.ai.runtime.interrupt(space.id)).toEqual({ stopped: false });
  });

  it('starts a space on the model its work needs, unless you picked one (ADR 0039)', async () => {
    database = openDatabase({ file: ':memory:' });
    const tiered = (id: string, tier: 'small' | 'balanced' | 'frontier', extra = {}) => ({
      id,
      label: id,
      efforts: ['low', 'medium', 'high'] as const,
      contextWindow: 200_000,
      tier,
      version: 1,
      ...extra,
    });
    fake = createFakeProvider({
      models: [
        tiered('t-front', 'frontier', { default: true }),
        tiered('t-bal', 'balanced'),
        tiered('t-small', 'small'),
      ],
      capabilities: { subagents: true },
    });
    const registry = new ProviderRegistry().register(
      { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
      fake,
    );
    core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } } });
    core.settings.set({ key: 'ai.provider', value: 'fake' });
    const project = core.projects.create({ repoPath: tmp, name: 'web' });
    const make = (title: string) =>
      core.spaces.create({ projectId: project.id, title, branch: title, base: 'main', worktreePath: tmp });
    // Everyday work: the frontier model at medium, with searching sub-agents on the small one.
    const a = make('a');
    await core.ai.runtime.send(a.id, { text: 'hi' });
    await idle(a.id);
    expect(fake.started.at(-1)).toMatchObject({
      model: 't-front',
      effort: 'medium',
      subagents: { max: 3, explore: { model: 't-small', effort: 'medium' } },
    });
    // A model you set in Settings wins over the route.
    core.settings.set({ key: 'ai.model', value: 't-bal' });
    const b = make('b');
    await core.ai.runtime.send(b.id, { text: 'hi' });
    await idle(b.id);
    expect(fake.started.at(-1)).toMatchObject({ model: 't-bal' });
    // Off: the provider's default, and sub-agents keep their cap without a model of their own.
    core.settings.set({ key: 'ai.model', value: '' });
    core.settings.set({ key: 'ai.autoModel', value: false });
    core.settings.set({ key: 'ai.subAgents', value: 0 });
    const c = make('c');
    await core.ai.runtime.send(c.id, { text: 'hi' });
    await idle(c.id);
    expect(fake.started.at(-1)).toMatchObject({ model: 't-front', subagents: { max: 0 } });
    expect(fake.started.at(-1)!.effort).toBeUndefined();
    // Settings shows what each kind of work starts on.
    core.settings.set({ key: 'ai.autoModel', value: true });
    const { routes } = await core.ai.runtime.routes();
    expect(Object.fromEntries(routes.map((r) => [r.workload, `${r.model} ${r.effort}`]))).toMatchObject({
      space: 't-front medium',
      chat: 't-bal medium',
      subagent: 't-small medium',
      // No flagship: large work goes to the frontier model at a higher effort.
      space_large: 't-front high',
    });
  });

  it('caps sub-agents per space as Settings says', async () => {
    const space = setup(undefined);
    await core.ai.runtime.send(space.id, { text: 'hi' });
    await idle(space.id);
    core.settings.set({ key: 'ai.subAgents', value: 1 });
    const requirement = fake.started.at(-1)!.toolPermit!;
    const agent = (id: string) => requirement.check({ tool: 'Agent', id, input: {} });
    expect(agent('t1').decision).not.toBe('deny');
    expect(agent('t2')).toMatchObject({
      decision: 'deny',
      reason: expect.stringMatching(/most Settings allows/),
    });
    core.settings.set({ key: 'ai.subAgents', value: 0 });
    expect(agent('t3')).toMatchObject({ decision: 'deny', reason: expect.stringMatching(/off in Settings/) });
    // t1 never sent its result (a stopped turn): once a turn ends it no longer holds the slot.
    core.settings.set({ key: 'ai.subAgents', value: 1 });
    await core.ai.runtime.send(space.id, { text: 'again' });
    await idle(space.id);
    expect(agent('t4').decision).not.toBe('deny');
  });

  it('switches models and refuses ones the provider does not have', async () => {
    const space = setup();
    await core.ai.runtime.send(space.id, { text: 'hi' });
    await idle(space.id);
    await core.ai.runtime.setModel(space.id, 'fake-small');
    expect(timeline(space.id).live.model).toBe('fake-small');
    expect(core.spaces.get(space.id).model).toBe('fake-small');
    await expect(core.ai.runtime.setModel(space.id, 'nope')).rejects.toThrow(/has no model nope/);
    await expect(core.ai.runtime.setModel(space.id, 'fake-small', 'high')).rejects.toThrow(
      /doesn't take effort/,
    );
    const record = [...fake.sessions.values()][0]!;
    expect(record.model).toBe('fake-small');
  });

  it('compacts after the running turn when asked during it', async () => {
    const requirement = createLatch();
    const space = setup(async function* () {
      await requirement.wait;
      yield { type: 'text', text: 'x'.repeat(8000) };
    });
    await core.ai.runtime.send(space.id, { text: 'write a lot' });
    expect(await core.ai.runtime.compact(space.id)).toEqual({ queued: true });
    expect(timeline(space.id).live.compactPending).toBe(true);
    requirement.open();
    const t = await waitFor(() => {
      const t = timeline(space.id);
      return t.entries.some((e) => e.kind === 'compact') && t;
    });
    expect(t.live.compactPending).toBe(false);
    expect([...fake.sessions.values()][0]!.compactions).toBe(1);
  });

  it('resumes the chapter session after it was closed', async () => {
    const space = setup();
    await core.ai.runtime.send(space.id, { text: 'one' });
    await idle(space.id);
    const sessionId = core.ai.store.openChapter(space.id)!.agentSessionId!;
    await core.ai.runtime.closeSession(space.id);
    expect(timeline(space.id).live.sessionOpen).toBe(false);
    await core.ai.runtime.send(space.id, { text: 'two' });
    await idle(space.id);
    expect(fake.started.map((s) => s.resume)).toEqual([undefined, sessionId]);
    expect(fake.sessions.get(sessionId)!.turns).toBe(2);
  });

  it('starts a new session when the saved one is gone, and sends the message again', async () => {
    const space = setup();
    await core.ai.runtime.send(space.id, { text: 'one' });
    await idle(space.id);
    const lost = core.ai.store.openChapter(space.id)!.agentSessionId!;
    await core.ai.runtime.closeSession(space.id);
    fake.sessions.delete(lost);
    await core.ai.runtime.send(space.id, { text: 'two' });
    const t = await waitFor(() => {
      const t = timeline(space.id);
      return t.entries.some((e) => e.kind === 'assistant' && e.text.includes('two')) && t;
    });
    const kinds = t.entries.map((e) => e.kind);
    expect(kinds.filter((k) => k === 'user')).toHaveLength(2);
    expect(t.entries.some((e) => e.kind === 'system' && e.text.includes('saved session'))).toBe(true);
    expect(fake.started.map((s) => s.resume)).toEqual([undefined, lost, undefined]);
    const now = core.ai.store.openChapter(space.id)!.agentSessionId;
    expect(now).toBeTruthy();
    expect(now).not.toBe(lost);
  });

  it("knows the providers' own words for a lost session", () => {
    // What the Claude and ACP providers say when a session to resume is gone.
    expect(isLostSession('No conversation found with session ID: abc')).toBe(true);
    expect(
      isLostSession(
        'This conversation is gone from Claude. It may have been deleted, or made with another account.',
      ),
    ).toBe(true);
    expect(isLostSession('This conversation is gone from Goose. It may have been deleted.')).toBe(true);
    expect(isLostSession('Claude is rate limited.')).toBe(false);
  });

  it('keeps the saved session when a resumed turn fails for another reason', async () => {
    const space = setup(async function* ({ message, session }) {
      if (session.turns > 1) throw new Error('No conversation found: the connection dropped.');
      yield { type: 'text', text: `Done: ${message.text}.` };
    });
    await core.ai.runtime.send(space.id, { text: 'one' });
    await idle(space.id);
    const saved = core.ai.store.openChapter(space.id)!.agentSessionId!;
    await core.ai.runtime.closeSession(space.id);
    await core.ai.runtime.send(space.id, { text: 'two' });
    await waitFor(() => timeline(space.id).entries.some((e) => e.kind === 'error'));
    await idle(space.id);
    // The agent took the session up again, so the failure isn't a lost session.
    expect(core.ai.store.openChapter(space.id)!.agentSessionId).toBe(saved);
    expect(fake.started).toHaveLength(2);
    expect(timeline(space.id).entries.some((e) => e.text.includes('saved session'))).toBe(false);
  });

  it('compacts a large resumed session first when Save tokens is on', async () => {
    const space = setup();
    await core.ai.runtime.send(space.id, { text: 'one' });
    await idle(space.id);
    const chapter = core.ai.store.openChapter(space.id)!;
    core.ai.store.updateChapter(chapter.id, { contextUsed: 400_000 });
    core.settings.set({ key: 'ai.saveTokens', value: true });
    core.settings.set({ key: 'ai.compactAt', value: 300_000 });
    await core.ai.runtime.closeSession(space.id);
    await core.ai.runtime.send(space.id, { text: 'two' });
    await idle(space.id);
    expect(fake.sessions.get(chapter.agentSessionId!)!.compactions).toBe(1);
    expect(timeline(space.id).entries.some((e) => e.text.includes('to save tokens'))).toBe(true);
  });

  it('keeps a turn open for background tasks, up to the limit', async () => {
    const space = setup(
      async function* () {
        yield { type: 'background', running: 1 };
        yield { type: 'text', text: 'started a watcher' };
      },
      { backgroundLimitMs: 60 },
    );
    await core.ai.runtime.send(space.id, { text: 'watch' });
    await waitFor(() => timeline(space.id).live.status === 'background');
    expect(core.ai.usage({ spaceId: space.id }).turns[0]!.status).toBe('background');
    await idle(space.id);
    expect(core.ai.usage({ spaceId: space.id }).turns[0]!.status).toBe('done');
  });

  it('records a running turn as interrupted on shutdown and after a crash', async () => {
    const space = setup();
    await core.ai.runtime.send(space.id, { text: 'long [slow]' });
    await core.shutdown();
    expect(core.ai.usage({ spaceId: space.id }).turns[0]).toMatchObject({ status: 'interrupted' });
    // The conversation says so, under the cut-off turn.
    expect(timeline(space.id).entries.at(-1)).toMatchObject({
      kind: 'system',
      text: ENGINE_STOPPED_SPACE_TURN,
    });
    // A turn left running by a crashed daemon is fixed up when the next one starts.
    database.db.update(turns).set({ status: 'running', endedAt: null }).run();
    const again = createCore(database);
    expect(again.ai.usage({ spaceId: space.id }).turns[0]!.status).toBe('interrupted');
  });

  it('starts sessions with the sandbox the daemon sets up, only for providers that can use it', async () => {
    const seen: string[] = [];
    const errors: string[] = [];
    const space = setup(undefined, {
      sessionSetup: (s, purpose) => {
        seen.push(`${s.id}:${purpose}`);
        return { sandbox: { profile: `(version 1) ; ${s.worktreePath}` } };
      },
      onError: (_e, context) => errors.push(context),
    });
    await core.ai.runtime.send(space.id, { text: 'hi' });
    await idle(space.id);
    expect(seen).toEqual([`${space.id}:work`]);
    expect(fake.started[0]!.sandbox).toBeUndefined();
    expect(errors).toContain('sandbox');

    await core.ai.runtime.closeSession(space.id);
    (fake.capabilities as { sandbox: boolean }).sandbox = true;
    await core.ai.runtime.send(space.id, { text: 'again' });
    await idle(space.id);
    expect(fake.started.at(-1)!.sandbox).toEqual({ profile: `(version 1) ; ${tmp}` });
  });

  it('gives a refreshed MCP sign-in only to running sessions that use that server', async () => {
    const server = {
      transport: 'http' as const,
      url: 'https://docs.test/mcp',
      headers: {},
      secretHeaders: {},
    };
    const space = setup(undefined, {
      sessionSetup: () => ({ guard: () => ({ decision: 'allow' as const }), mcpServers: { docs: server } }),
    });
    (fake.capabilities as { mcp: boolean }).mcp = true;
    await core.ai.runtime.send(space.id, { text: 'hi' });
    await idle(space.id);
    expect(await core.ai.runtime.refreshMcpServers(['other'])).toBe(0);
    expect(await core.ai.runtime.refreshMcpServers(['docs', 'other'])).toBe(1);
    expect(fake.refreshed).toEqual([['docs']]);
    await core.ai.runtime.closeSession(space.id);
    expect(await core.ai.runtime.refreshMcpServers(['docs'])).toBe(0);
  });

  it("swaps a space's MCP servers for run_code in code mode, only where host tools run", async () => {
    const requirements: boolean[] = [];
    const server = { transport: 'stdio' as const, command: 'x', args: [], env: {}, secretEnv: {} };
    const space = setup(undefined, {
      sessionSetup: () => ({
        guard: () => ({ decision: 'allow' as const }),
        mcpServers: { linear: server },
        mcpInstructions: 'MCP servers in this session.',
        codeInstructions: 'MCP tools in this session are reached through code.',
        codeTools: ({ requirement }) => {
          requirements.push(Boolean(requirement));
          return [
            {
              name: 'run_code',
              description: 'Runs code.',
              input: {},
              readOnly: true,
              run: async () => ({ text: '1' }),
            },
          ];
        },
      }),
    });
    (fake.capabilities as { mcp: boolean }).mcp = true;
    (fake.capabilities as { hostTools: boolean }).hostTools = true;
    await core.ai.runtime.send(space.id, { text: 'hi' });
    await idle(space.id);
    const first = fake.started.at(-1)!;
    expect(first.mcpServers).toBeUndefined();
    expect(first.hostTools?.tools.map((t) => t.name)).toContain('run_code');
    expect(first.instructions).toContain('reached through code');
    expect(first.instructions).not.toContain('MCP servers in this session.');
    expect(requirements).toEqual([true]);

    await core.ai.runtime.closeSession(space.id);
    (fake.capabilities as { hostTools: boolean }).hostTools = false;
    await core.ai.runtime.send(space.id, { text: 'again' });
    await idle(space.id);
    const second = fake.started.at(-1)!;
    expect(second.mcpServers).toEqual({ linear: server });
    expect(second.hostTools).toBeUndefined();
    expect(second.instructions).toContain('MCP servers in this session.');
  });

  it('says in the timeline what the sandbox blocked, once per path', async () => {
    const eperm = 'touch: /opt/shared/cache/x: Operation not permitted';
    const space = setup(
      function* (turn) {
        const n = turn.session.turns;
        yield { type: 'tool_use', id: `b${n}`, name: 'Bash', input: { command: 'touch x' } };
        yield { type: 'tool_result', toolUseId: `b${n}`, ok: false, output: eperm };
        yield { type: 'text', text: 'Blocked.' };
      },
      { sessionSetup: () => ({ sandbox: { profile: '(version 1)' } }) },
    );
    (fake.capabilities as { sandbox: boolean }).sandbox = true;
    await core.ai.runtime.send(space.id, { text: 'one' });
    await idle(space.id);
    await core.ai.runtime.send(space.id, { text: 'two' });
    const t = await idle(space.id);
    const notes = t.entries.filter((e) => e.kind === 'system' && e.text.startsWith('The sandbox blocked'));
    expect(notes.map((e) => e.text)).toEqual([
      'The sandbox blocked access to /opt/shared/cache/x. Agents write only in the space, temp folders and Strukt’s tool caches. Run it yourself in a terminal if it has to write there.',
    ]);
  });

  it('needs a folder and a provider', async () => {
    const space = setup();
    const bare = core.spaces.create({
      projectId: space.projectId,
      title: 'No folder',
      branch: 'c',
      base: 'main',
    });
    await expect(core.ai.runtime.send(bare.id, { text: 'hi' })).rejects.toThrow(/no folder yet/);
    await expect(core.ai.runtime.send(space.id, { text: '  ' })).rejects.toThrow(/Write a message/);
    const none = createCore(database);
    expect(none.ai.timeline({ spaceId: space.id }).live.status).toBe('idle');
    await expect(none.ai.runtime.send(space.id, { text: 'hi' })).rejects.toThrow(/No agent provider/);
  });

  it('opens new spaces in the default mode and remembers the mode per space', () => {
    const space = setup();
    expect(space.mode).toBe('editor');
    core.settings.set({
      key: 'spaces.defaultMode',
      value: 'ai',
      scope: { scope: 'project', id: space.projectId },
    });
    const next = core.spaces.create({ projectId: space.projectId, title: 'Two', branch: 'c', base: 'main' });
    expect(next.mode).toBe('ai');
    expect(core.spaces.setMode({ spaceId: space.id, mode: 'ai' }).mode).toBe('ai');
  });
});

describe('changes', () => {
  it('lists files changed in the space and marks the ones the AI wrote this turn', async () => {
    const ident = {
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    };
    await git(['init', '-q', '-b', 'main', tmp], { cwd: tmp });
    await writeFile(path.join(tmp, 'price.ts'), 'a\n');
    await writeFile(path.join(tmp, 'mine.ts'), 'a\n');
    await git(['add', '.'], { cwd: tmp });
    await git(['commit', '-q', '-m', 'init'], { cwd: tmp, env: ident });
    const space = setup(async function* ({ session }) {
      await writeFile(path.join(tmp, 'price.ts'), 'a\nb\n');
      yield {
        type: 'tool_use',
        id: `e${session.turns}`,
        name: 'Edit',
        input: { file_path: path.join(tmp, 'price.ts') },
      };
      yield { type: 'text', text: 'Edited.' };
    });
    await writeFile(path.join(tmp, 'mine.ts'), 'mine\n');
    await core.ai.runtime.send(space.id, { text: 'fix the price' });
    await idle(space.id);
    const changes = await core.ai.changes.list(space.id);
    expect(changes.all.map((f) => [f.path, f.byAi, f.added])).toEqual([
      ['mine.ts', false, 1],
      ['price.ts', true, 1],
    ]);
    expect(changes.thisTurn.map((f) => f.path)).toEqual(['price.ts']);
    expect((await core.ai.changes.diff(space.id, 'price.ts')).diff).toContain('+b');
    await expect(core.ai.changes.diff(space.id, 'nope.ts')).rejects.toThrow(/no changes/);
  });

  it("tracks each turn's own hunks, keeps and reverts only the AI's lines", async () => {
    const ident = {
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    };
    const file = path.join(tmp, 'price.ts');
    const base = [
      'import x',
      'const a = 1',
      'const b = 2',
      'const c = 3',
      'const d = 4',
      'export {}',
      '',
    ].join('\n');
    await git(['init', '-q', '-b', 'main', tmp], { cwd: tmp });
    await writeFile(file, base);
    await git(['add', '.'], { cwd: tmp });
    await git(['commit', '-q', '-m', 'init'], { cwd: tmp, env: ident });
    // Each message says how the AI rewrites price.ts: "replace <from>|<to>".
    const space = setup(async function* ({ message, session }) {
      const [, from, to] = /replace (.+)\|(.+)/.exec(message.text) ?? [];
      if (from && to) {
        const now = await readFile(file, 'utf8');
        await writeFile(file, now.replace(from, to));
        yield { type: 'tool_use', id: `e${session.turns}`, name: 'Edit', input: { file_path: file } };
      }
      yield { type: 'text', text: 'Done.' };
    });

    await core.ai.runtime.send(space.id, { text: 'replace b = 2|b = 20' });
    await idle(space.id);
    await core.ai.changes.settled(space.id);
    // Your own edit, above the AI's line, between the turns.
    await writeFile(file, `// mine\n${await readFile(file, 'utf8')}`);
    await core.ai.runtime.send(space.id, { text: 'replace d = 4|d = 40' });
    await idle(space.id);
    await core.ai.changes.settled(space.id);

    let hunks = await core.ai.changes.hunks(space.id);
    expect(hunks.agent).toBe('Fake agent');
    expect(hunks.turn).toMatchObject({ seq: 2, running: false });
    // Each turn's one line, from what the agent said at its end.
    expect(Object.values(hunks.summaries ?? {})).toEqual(['Done', 'Done']);
    const [first, second] = hunks.files[0]!.hunks;
    expect(hunks.files.map((f) => f.path)).toEqual(['price.ts']);
    expect(first).toMatchObject({
      turnSeq: 1,
      line: 4,
      added: 1,
      removed: ['const b = 2\n'],
      state: 'live',
      thisTurn: false,
    });
    expect(second).toMatchObject({
      turnSeq: 2,
      line: 6,
      removed: ['const d = 4\n'],
      state: 'live',
      thisTurn: true,
    });

    // Revert removes only the first turn's hunk: your line and turn 2's change stay.
    await core.ai.changes.revert(space.id, first!.id);
    expect(await readFile(file, 'utf8')).toBe(
      [
        '// mine',
        'import x',
        'const a = 1',
        'const b = 2',
        'const c = 3',
        'const d = 40',
        'export {}',
        '',
      ].join('\n'),
    );
    hunks = await core.ai.changes.hunks(space.id);
    expect(hunks.files[0]!.hunks.map((h) => h.turnSeq)).toEqual([2]);

    // You edit turn 2's line: it shows as edited and won't revert.
    await writeFile(file, (await readFile(file, 'utf8')).replace('d = 40', 'd = 41'));
    hunks = await core.ai.changes.hunks(space.id);
    expect(hunks.files[0]!.hunks[0]).toMatchObject({ state: 'edited' });
    await expect(core.ai.changes.revert(space.id, hunks.files[0]!.hunks[0]!.id)).rejects.toThrow(
      /won't revert/,
    );
    // Keep takes it off the list.
    await core.ai.changes.keep(space.id, hunks.files[0]!.hunks[0]!.id);
    expect((await core.ai.changes.hunks(space.id)).files).toEqual([]);

    // The turn diff reads each side of a turn.
    const turn = await core.ai.changes.turnFiles(space.id);
    expect(turn).toMatchObject({ turn: { seq: 2 }, paths: ['price.ts'] });
    const before = await core.ai.changes.turnFile(space.id, turn.turn!.id, 'price.ts', 'before');
    const after = await core.ai.changes.turnFile(space.id, turn.turn!.id, 'price.ts', 'after');
    expect(before.text).toContain('const d = 4\n');
    expect(after.text).toContain('const d = 40\n');
    await expect(core.ai.changes.turnFile(space.id, 'trn_nope', 'price.ts', 'after')).rejects.toThrow(
      /not in this space/,
    );
    // The snapshots never moved HEAD or the index.
    expect((await git(['status', '--porcelain'], { cwd: tmp })).trim()).toBe('M price.ts');
  });

  it('reverts a file the AI created by removing it', async () => {
    await git(['init', '-q', '-b', 'main', tmp], { cwd: tmp });
    const space = setup(async function* ({ session }) {
      await writeFile(path.join(tmp, 'new.ts'), 'export const n = 1;\n');
      yield {
        type: 'tool_use',
        id: `w${session.turns}`,
        name: 'Write',
        input: { file_path: path.join(tmp, 'new.ts') },
      };
      yield { type: 'text', text: 'Created.' };
    });
    await core.ai.runtime.send(space.id, { text: 'make a file' });
    await idle(space.id);
    const hunks = await core.ai.changes.hunks(space.id, 'new.ts');
    expect(hunks.files[0]!.hunks[0]).toMatchObject({ line: 1, added: 1, removed: [] });
    await core.ai.changes.revert(space.id, hunks.files[0]!.hunks[0]!.id);
    await expect(readFile(path.join(tmp, 'new.ts'), 'utf8')).rejects.toThrow();
  });

  it('never reverts through a link the agent put in place of a folder', async () => {
    await git(['init', '-q', '-b', 'main', tmp], { cwd: tmp });
    const outside = await mkdtemp(path.join(os.tmpdir(), 'strukt-outside-'));
    await writeFile(path.join(outside, 'v.txt'), 'line1\nline2\n');
    const space = setup(async function* ({ session }) {
      if (session.turns === 1) {
        await mkdir(path.join(tmp, 'cfg'), { recursive: true });
        await writeFile(path.join(tmp, 'cfg', 'v.txt'), 'line1\nline2\n');
        yield {
          type: 'tool_use',
          id: 'w1',
          name: 'Write',
          input: { file_path: path.join(tmp, 'cfg', 'v.txt') },
        };
      } else {
        // A later turn swaps the folder for a link to somewhere outside the space.
        await rm(path.join(tmp, 'cfg'), { recursive: true, force: true });
        await symlink(outside, path.join(tmp, 'cfg'));
      }
      yield { type: 'text', text: 'Done.' };
    });
    await core.ai.runtime.send(space.id, { text: 'write it' });
    await idle(space.id);
    const before = await core.ai.changes.hunks(space.id);
    const id = before.files[0]!.hunks[0]!.id;
    await core.ai.runtime.send(space.id, { text: 'now the link' });
    await idle(space.id);
    await expect(core.ai.changes.revert(space.id, id)).rejects.toThrow();
    expect(await readFile(path.join(outside, 'v.txt'), 'utf8')).toBe('line1\nline2\n');
    await rm(outside, { recursive: true, force: true });
  });
});

describe('turn summaries', () => {
  it("takes the first sentence of the agent's last message", () => {
    const e = (kind: string, text: string) => ({ kind, text });
    expect(
      turnSummary([
        e('assistant', 'Looking.'),
        e('tool_use', 'Edit'),
        e('assistant', '**Fixed** the yearly price. Tests pass.'),
      ]),
    ).toBe('Fixed the yearly price');
    expect(turnSummary([e('user', 'hi')])).toBeNull();
    expect(turnSummary([e('assistant', 'x'.repeat(300))])).toHaveLength(120);
  });
});
