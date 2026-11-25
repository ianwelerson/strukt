import { createCore, type Core } from '@strukt/core';
import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry, type AgentEvent, type HostTool, type McpServerSpec } from '@strukt/providers';
import { createFakeProvider, type FakeProvider, type FakeScript } from '@strukt/providers/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createHome,
  ENGINE_STOPPED_TURN,
  mentionedTicket,
  resolveProject,
  type HomeService,
  type RouterProcedure,
} from '../src/index';

/** The bits of a turn the scripts below use: run a host tool like a real provider would. */
async function* useTool(tools: readonly HostTool[], name: string, args: Record<string, unknown>, n: number) {
  const id = `tu-${n}`;
  yield { type: 'tool_use', id, name: `mcp__strukt__${name}`, input: args } as AgentEvent;
  const t = tools.find((x) => x.name === name);
  const out = t ? await t.run(args) : { text: `no tool ${name}`, isError: true };
  yield { type: 'tool_result', toolUseId: id, ok: !out.isError, output: out.text } as AgentEvent;
  return out.text;
}

/** Home on the fake agent: starts work and answers "what needs me?" through its tools. */
const homeScript: FakeScript = async function* ({ message, session }) {
  const tools = session.options.hostTools?.tools ?? [];
  const said = message.text
    .replace(/<snapshot>[\s\S]*?<\/snapshot>\s*/, '')
    .replace(/<decisions>[\s\S]*?<\/decisions>\s*/, '');
  if (/start working on/i.test(said)) {
    const out: string = yield* useTool(
      tools,
      'start_work',
      {
        request: said,
        title: 'Pricing toggle',
        brief: [
          'Add a monthly / yearly toggle above the plan cards in apps/web/app/routes/pricing.tsx. Default: yearly.',
          "Use PriceTag's per-month price from the yearly price fix.",
        ],
      },
      1,
    );
    yield { type: 'text', text: out.includes('Ready to create') ? 'Here is what I found.' : out };
    return;
  }
  if (/what needs me/i.test(said)) {
    const out: string = yield* useTool(tools, 'home_needsYou', {}, 1);
    const n = JSON.parse(out) as {
      inbox: { title: string }[];
      reviews: { title: string }[];
      work: { title: string }[];
    };
    yield { type: 'text', text: [...n.inbox, ...n.reviews, ...n.work].map((x) => `- ${x.title}`).join('\n') };
    return;
  }
  const ask = /^ask (\S+) (.+)$/m.exec(said);
  if (ask) {
    const out: string = yield* useTool(tools, 'ask_space', { spaceId: ask[1], question: ask[2] }, 1);
    yield { type: 'text', text: out };
    return;
  }
  const push = /^push (\S+)$/m.exec(said);
  if (push) {
    const out: string = yield* useTool(tools, 'spaces_push', { spaceId: push[1] }, 1);
    yield { type: 'text', text: out };
    return;
  }
  if (/remember/i.test(said)) {
    yield* useTool(tools, 'remember', { group: 'rules', text: "Don't start new spaces after 19:00." }, 1);
  }
  if (/pause queue/i.test(said)) {
    yield* useTool(tools, 'queue_addBrief', { title: 'Later', projectId: 'nope' }, 1);
  }
  yield { type: 'text', text: `Done: ${said.slice(0, 60)}` };
};

/** The router as Home sees it, for these tests: a few procedures run against the core. */
function fakeRouter(core: Core, home: () => HomeService, calls: { path: string; input: unknown }[]) {
  const procedures: RouterProcedure[] = [
    {
      path: 'spaces.list',
      kind: 'query',
      meta: { tier: 'read', title: 'List spaces', description: 'Lists spaces.' },
      input: z.object({}).default({}),
    },
    {
      path: 'spaces.create',
      kind: 'mutation',
      meta: { tier: 'confirm', title: 'New space', description: 'Creates a space.' },
      input: z.object({ projectId: z.string(), title: z.string() }).passthrough(),
    },
    {
      path: 'queue.addBrief',
      kind: 'mutation',
      meta: { tier: 'confirm', title: 'Add a brief', description: 'Adds a brief to the queue.' },
      input: z.object({ title: z.string().min(1), projectId: z.string() }).passthrough(),
    },
    {
      path: 'spaces.push',
      kind: 'mutation',
      meta: { tier: 'confirm', title: 'Push the branch', description: 'Pushes it.' },
      input: z.object({ spaceId: z.string(), force: z.boolean().default(false) }),
    },
    {
      path: 'home.needsYou',
      kind: 'query',
      meta: { tier: 'read', title: 'What needs you', description: 'Lists it.' },
      input: undefined,
    },
    {
      path: 'inbox.answer',
      kind: 'mutation',
      meta: { tier: 'never', title: 'Answer', description: 'Answers.' },
      input: undefined,
    },
  ];
  const call = async (path: string, input: unknown) => {
    calls.push({ path, input });
    if (path === 'spaces.list') return core.spaces.list({});
    if (path === 'home.needsYou') return home().needsYou();
    if (path === 'spaces.create') {
      const i = input as { projectId: string; title: string; stackedOn?: string; autonomy?: 'light' };
      const base = i.stackedOn ? core.spaces.get(i.stackedOn).branch : 'main';
      return core.spaces.create({
        projectId: i.projectId,
        title: i.title,
        branch: 'pricing-toggle',
        base,
        ...(i.autonomy ? { autonomy: i.autonomy } : {}),
      });
    }
    if (path === 'queue.addBrief') return core.queue.addBrief(input as never);
    throw new Error(`no ${path}`);
  };
  return { procedures, call };
}

let database: Database;
let core: Core;
let home: HomeService;
let provider: FakeProvider;
let folder: string;
let clock: number;
let calls: { path: string; input: unknown }[];
let web: string;
let yearly: string;

const untilIdle = async () => {
  for (let i = 0; i < 400 && home.isRunning(); i++) await new Promise((r) => setTimeout(r, 5));
  await home.idle();
};

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'strukt-home-'));
  database = openDatabase({ file: ':memory:' });
  provider = createFakeProvider({ script: homeScript });
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    provider,
  );
  core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } } });
  core.settings.set({ key: 'ai.provider', value: 'fake' });
  clock = new Date(2026, 10, 5, 15, 42).getTime();
  calls = [];
  const router = fakeRouter(core, () => home, calls);
  home = createHome({
    database,
    core,
    procedures: () => router.procedures,
    call: router.call,
    cwd: folder,
    now: () => clock,
    vitals: () => ({ memory: { freePct: 52, level: 'ok' }, slots: { used: 2, capacity: 4, mode: 'auto' } }),
    askPollMs: 5,
  });
  const repo = join(folder, 'harbor');
  web = core.projects.create({ repoPath: repo, name: 'web', appPath: 'apps/web', kind: 'monorepo' }).id;
  core.projects.create({ repoPath: repo, name: 'api', appPath: 'apps/api', kind: 'monorepo' });
  core.projects.create({ repoPath: join(folder, 'strukt'), name: 'strukt' });
  const space = core.spaces.create({
    projectId: web,
    title: 'Yearly price shown as monthly',
    branch: 'ord-12-yearly-price',
    base: 'main',
    status: 'working',
    worktreePath: folder,
  });
  yearly = space.id;
  // The yearly price fix changed PriceTag.
  const chapter = core.ai.store.createChapter({
    spaceId: yearly,
    title: '',
    provider: 'fake',
    model: 'fake-large',
  });
  core.ai.store.append({
    spaceId: yearly,
    chapterId: chapter.id,
    kind: 'tool_use',
    text: 'Edit',
    data: { writes: true, file: 'apps/web/app/components/PriceTag.tsx' },
  });
});
afterEach(async () => {
  await home.shutdown();
  await core.shutdown();
  database.close();
  rmSync(folder, { recursive: true, force: true });
});

describe('starting work from chat', () => {
  it('resolves "harbor web" to the web app and finds tickets only when mentioned', () => {
    const projects = core.projects.list();
    const r = resolveProject('Start working on harbor web: add a pricing toggle', projects);
    expect(r.kind === 'found' && r.project.id).toBe(web);
    expect(resolveProject('the harbor thing', projects).kind).toBe('ambiguous');
    expect(mentionedTicket('Start on ORD-14 now')).toBe('ORD-14');
    expect(mentionedTicket('add a monthly / yearly toggle')).toBeNull();
  });

  it('proposes the right project and stacking, and creates only after you confirm', async () => {
    await home.send({
      text: 'Start working on harbor web: add a monthly / yearly toggle to the pricing page. Default to yearly.',
    });
    await untilIdle();
    const t = home.timeline();
    const card = t.actions.find((a) => a.kind === 'create_space')!;
    expect(card.status).toBe('pending');
    expect((card.found as { project: { id: string } }).project.id).toBe(web);
    expect((card.found as { stackedOn: { spaceId: string } }).stackedOn.spaceId).toBe(yearly);
    expect((card.found as { ticket: unknown }).ticket).toBeNull();
    expect(card.input).toMatchObject({ projectId: web, title: 'Pricing toggle', stackedOn: yearly });
    // Nothing was created yet.
    expect(calls.filter((c) => c.path === 'spaces.create')).toEqual([]);
    expect(core.spaces.list({})).toHaveLength(1);
    expect(t.spaces.map((s) => s.id)).toContain(yearly);

    const done = await home.confirm({ actionId: card.id, start: 'start' });
    expect(done.status).toBe('done');
    const created = calls.find((c) => c.path === 'spaces.create')!.input as Record<string, unknown>;
    expect(created).toMatchObject({
      projectId: web,
      title: 'Pricing toggle',
      stackedOn: yearly,
      start: 'start',
    });
    expect(String(created.brief)).toContain('PriceTag');
    const spaceId = (done.result as { spaceId: string }).spaceId;
    expect(core.spaces.get(spaceId).base).toBe('ord-12-yearly-price');
    // The live tile reads the new space from the timeline.
    expect(home.timeline().spaces.map((s) => s.id)).toContain(spaceId);
    await expect(home.confirm({ actionId: card.id })).rejects.toThrow(/already answered/);
  });

  it('adds the work to the queue instead, with your edits', async () => {
    await home.send({ text: 'Start working on harbor web: pricing toggle' });
    await untilIdle();
    const card = home.timeline().actions.find((a) => a.kind === 'create_space')!;
    expect((card.found as { autonomy: string }).autonomy).toBe('medium');
    await home.confirm({
      actionId: card.id,
      start: 'queue',
      edits: { title: 'Toggle on pricing', autonomy: 'full' },
    });
    expect(calls.at(-1)).toMatchObject({
      path: 'queue.addBrief',
      input: { title: 'Toggle on pricing', projectId: web, autonomy: 'full' },
    });
  });

  it('creates the space with the approval level picked on the card', async () => {
    await home.send({ text: 'Start working on harbor web: pricing toggle' });
    await untilIdle();
    const card = home.timeline().actions.find((a) => a.kind === 'create_space')!;
    const done = await home.confirm({ actionId: card.id, start: 'start', edits: { autonomy: 'light' } });
    expect(calls.find((c) => c.path === 'spaces.create')!.input).toMatchObject({ autonomy: 'light' });
    expect(core.spaces.get((done.result as { spaceId: string }).spaceId).autonomy).toBe('light');
  });
});

describe('pushes for a project with no checks (ADR 0007, 9 November 2026)', () => {
  it("refuses Home's push before any card and tells it to hand it to you", async () => {
    await home.send({ text: `push ${yearly}` });
    await untilIdle();
    const tool = home.timeline().messages.find((m) => m.kind === 'tool')!;
    expect(tool.text).toBe('spaces_push');
    expect(tool.data.ok).toBe(false);
    const reply = home
      .timeline()
      .messages.filter((m) => m.kind === 'assistant')
      .at(-1)!.text;
    expect(reply).toMatch(/^No checks set for this project, so Strukt doesn't push or open a PR/);
    expect(reply).toMatch(/Hand it to the user/);
    expect(home.timeline().actions).toEqual([]);
    expect(calls.filter((c) => c.path === 'spaces.push')).toEqual([]);
  });

  it('asks you first as before when the project has checks', async () => {
    core.projects.update({ projectId: web, commands: { checks: 'pnpm test' } });
    await home.send({ text: `push ${yearly}` });
    await untilIdle();
    const card = home.timeline().actions.at(-1)!;
    expect(card).toMatchObject({ path: 'spaces.push', status: 'pending' });
    expect(calls.filter((c) => c.path === 'spaces.push')).toEqual([]);
  });
});

describe('what needs you', () => {
  it('lists exactly the open items across the Inbox, reviews and Work', async () => {
    core.inbox.add({
      kind: 'question',
      spaceId: yearly,
      title: 'Round odd yearly prices up?',
      blocking: false,
    });
    await home.send({ text: 'what needs me?' });
    await untilIdle();
    const reply = home
      .timeline()
      .messages.filter((m) => m.kind === 'assistant')
      .at(-1)!.text;
    expect(reply).toBe('- Round odd yearly prices up?');
    const tool = home.timeline().messages.find((m) => m.kind === 'tool')!;
    expect(tool.text).toBe('home_needsYou');
    expect(tool.data.ok).toBe(true);
  });
});

describe('the Home session', () => {
  it('prefixes each message with a snapshot and has only Strukt tools', async () => {
    await home.send({ text: 'hello' });
    await untilIdle();
    const s = [...provider.sessions.values()][0]!;
    expect(s.options.hostTools?.only).toBe(true);
    const names = s.options.hostTools!.tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(['spaces_list', 'queue_addBrief', 'start_work', 'ask_space', 'remember']),
    );
    expect(names).not.toContain('inbox_answer');
    const sent = s.received[0]!.text;
    expect(sent).toMatch(/^<snapshot>\nNow: 2026-11-05 15:42/);
    expect(sent).toContain('"Yearly price shown as monthly"');
    expect(sent).toContain('Memory: 52% free, ok');
    expect(sent).toContain('Slots: 2 / 4 (auto)');
    expect(sent).toContain('Reviews waiting: 0');
    expect(sent.endsWith('hello')).toBe(true);
    expect(home.timeline().messages.map((m) => m.kind)).toEqual(['user', 'assistant']);
  });

  it('leaves features that are off out of the snapshot and the tools', async () => {
    core.settings.set({ key: 'features.reviews', value: false });
    core.settings.set({ key: 'features.work', value: false });
    expect(home.snapshot()).not.toContain('Reviews waiting');
    expect(home.snapshot()).not.toContain('Work:');
    expect(home.tools().some((t) => t.name.startsWith('queue_'))).toBe(false);
  });

  it('turns off completely with the home feature', async () => {
    core.settings.set({ key: 'features.home', value: false });
    await expect(home.send({ text: 'hi' })).rejects.toThrow(/turned off/);
    expect(home.timeline().on).toBe(false);
    await home.tick();
    expect(home.store.chapters()).toEqual([]);
  });

  it('asks before acting: a confirm tool only makes a card, and the next message hears the answer', async () => {
    await home.send({ text: 'pause queue' });
    await untilIdle();
    const card = home.timeline().actions[0]!;
    expect(card).toMatchObject({ kind: 'call', path: 'queue.addBrief', status: 'pending' });
    expect(calls.some((c) => c.path === 'queue.addBrief')).toBe(false);
    home.decline({ actionId: card.id });
    await home.send({ text: 'ok' });
    await untilIdle();
    const s = [...provider.sessions.values()][0]!;
    expect(s.received.at(-1)!.text).toContain('The user declined "Add a brief"');
  });

  it('answers questions about a space from a read-only fork', async () => {
    const chapter = core.ai.store.openChapter(yearly)!;
    core.ai.store.updateChapter(chapter.id, { agentSessionId: 'fake-seeded' });
    provider.sessions.set('fake-seeded', {
      id: 'fake-seeded',
      options: { cwd: folder, model: 'fake-large' },
      model: 'fake-large',
      effort: undefined,
      history: [],
      received: [],
      folded: [],
      readOnly: false,
      turns: 0,
      compactions: 0,
      closed: false,
    });
    await home.send({ text: `ask ${yearly} how far along is it?` });
    await untilIdle();
    const fork = provider.started.find((o) => o.fork);
    expect(fork).toMatchObject({ resume: 'fake-seeded', readOnly: true });
    expect(home.timeline().messages.at(-1)!.kind).toBe('assistant');
  });

  it('remembers what you tell it and starts the next session with it', async () => {
    await home.send({ text: 'remember this' });
    await untilIdle();
    expect(home.memory.list().map((m) => [m.group, m.source])).toEqual([['rules', 'home']]);
    home.memory.add({ group: 'you', text: 'Most work happens without a ticket.' });
    await home.send({ text: 'next' });
    await untilIdle();
    const last = provider.started.at(-1)!;
    expect(last.instructions).toContain("Don't start new spaces after 19:00.");
    expect(last.instructions).toContain('Most work happens without a ticket.');
    expect(last.resume).toBeTruthy();
  });
});

describe('a lost session', () => {
  it('starts a new session when the saved one is gone, says so and answers', async () => {
    await home.send({ text: 'hello' });
    await untilIdle();
    const saved = provider.started.length;
    const lost = [...provider.sessions.keys()].at(-1)!;
    provider.sessions.delete(lost);
    // A change to memory starts the session again, resumed: the agent no longer has it.
    home.memory.add({ group: 'you', text: 'Most work happens without a ticket.' });
    await home.send({ text: 'still there?' });
    await untilIdle();
    expect(provider.started.slice(saved).map((s) => s.resume)).toEqual([lost, undefined]);
    const messages = home.timeline().messages;
    expect(messages.some((m) => m.kind === 'system' && m.text.includes('saved session'))).toBe(true);
    expect(messages.at(-1)!.kind).toBe('assistant');
    expect(messages.filter((m) => m.kind === 'user')).toHaveLength(2);
  });
});

describe('MCP servers', () => {
  it('starts the session again, resumed, when an app-wide server is added while Home is open', async () => {
    const servers: Record<string, McpServerSpec> = {};
    const router = fakeRouter(core, () => withServers, calls);
    const withServers = createHome({
      database,
      core,
      procedures: () => router.procedures,
      call: router.call,
      cwd: folder,
      now: () => clock,
      mcpServers: () => ({ ...servers }),
    });
    try {
      const settle = async () => {
        for (let i = 0; i < 400 && withServers.isRunning(); i++) await new Promise((r) => setTimeout(r, 5));
        await withServers.idle();
      };
      await withServers.send({ text: 'hello' });
      await settle();
      expect(provider.started.at(-1)!.mcpServers).toEqual({});
      const before = provider.started.length;
      await withServers.send({ text: 'again' });
      await settle();
      expect(provider.started).toHaveLength(before);
      servers.words = { transport: 'stdio', command: 'node', args: ['words.mjs'], env: {}, secretEnv: {} };
      await withServers.send({ text: 'use the words server' });
      await settle();
      expect(provider.started).toHaveLength(before + 1);
      expect(provider.started.at(-1)!.mcpServers).toHaveProperty('words');
      expect(provider.started.at(-1)!.resume).toBeTruthy();
    } finally {
      await withServers.shutdown();
    }
  });
});

describe('the engine stopping', () => {
  it('says under a turn it stopped in the middle of that it has no answer', async () => {
    const slow = createFakeProvider({
      id: 'slow',
      script: async function* ({ signal }) {
        yield { type: 'delta', text: 'Thinking' } as AgentEvent;
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
      },
    });
    const registry = new ProviderRegistry().register(
      { kind: 'agent', id: 'slow', displayName: 'Slow agent', auth: 'none', tested: true },
      slow,
    );
    const slowCore = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } } });
    slowCore.settings.set({ key: 'ai.provider', value: 'slow' });
    const router = fakeRouter(slowCore, () => stopping, calls);
    const stopping = createHome({
      database,
      core: slowCore,
      procedures: () => router.procedures,
      call: router.call,
      cwd: folder,
      now: () => clock,
    });
    await stopping.send({ text: 'a long question' });
    for (let i = 0; i < 100 && !slow.sessions.size; i++) await new Promise((r) => setTimeout(r, 5));
    await stopping.shutdown();
    await slowCore.shutdown();
    expect(stopping.timeline().messages.at(-1)).toMatchObject({ kind: 'system', text: ENGINE_STOPPED_TURN });
    // An engine stop while nothing runs adds nothing.
    const count = stopping.timeline().messages.length;
    await stopping.shutdown();
    expect(stopping.timeline().messages).toHaveLength(count);
  });
});

describe('chapters', () => {
  it('starts a new chapter at the end of each day, carrying open to-dos', async () => {
    await home.send({ text: 'hello' });
    await untilIdle();
    core.inbox.add({ kind: 'todo', spaceId: yearly, title: 'Check rounding on odd prices', blocking: false });
    clock += 24 * 60 * 60_000;
    await home.tick();
    const chapters = home.store.chapters();
    expect(chapters.map((c) => c.status)).toEqual(['closed', 'open']);
    expect(chapters[1]!.handover).toContain('Check rounding on odd prices');
    await home.send({ text: 'morning' });
    await untilIdle();
    const last = provider.started.at(-1)!;
    expect(last.resume).toBeUndefined();
    expect(last.instructions).toContain('Check rounding on odd prices');
  });

  it('starts one by hand with the last messages, and suggests one past the threshold', async () => {
    await home.send({ text: 'hello' });
    await untilIdle();
    const open = home.store.openChapter()!;
    home.store.updateChapter(open.id, { contextUsed: 150_000, contextWindow: 200_000 });
    expect(home.timeline().suggestChapter).toBe(true);
    const next = await home.chapters.start({ title: 'Tomorrow', carryLastMessages: true });
    expect(next.title).toBe('Tomorrow');
    expect(next.handover).toContain('Last messages, word for word');
    expect(home.timeline().chapter!.id).toBe(next.id);
  });
});

describe('morning brief and digests', () => {
  it('writes the brief once a day after its time, from what happened', () => {
    clock = new Date(2026, 10, 6, 8, 0).getTime();
    core.spaces.setStatus(yearly, 'in_review');
    expect(home.morningBrief()).toBeNull();
    clock = new Date(2026, 10, 6, 9, 5).getTime();
    const brief = home.morningBrief()!;
    expect(brief.text).toContain('"Yearly price shown as monthly" is done and waiting for your review');
    expect(brief.data.spaceIds).toEqual([yearly]);
    expect(home.morningBrief()).toBeNull();
  });

  it('says what still waits on you after a quiet night, never that nothing does', () => {
    clock = new Date(2026, 10, 6, 9, 5).getTime();
    home.morningBrief(true);
    core.inbox.add({ kind: 'question', spaceId: yearly, title: 'Which rounding?', blocking: true });
    clock = new Date(2026, 10, 7, 9, 5).getTime();
    const brief = home.morningBrief()!;
    expect(brief.text).toContain('one card waits');
    expect(brief.text).not.toContain('nothing waits on you');
  });

  it('batches what happened into one digest, at most every digest interval', () => {
    core.spaces.setStatus(yearly, 'in_review');
    core.events.append({ type: 'governor.level_changed', data: { from: 'ok', to: 'tight' } });
    const d = home.digest()!;
    expect(d.kind).toBe('digest');
    expect(d.text).toContain('waiting for your review');
    expect(d.text).toContain('Memory got tight once');
    core.spaces.setStatus(yearly, 'done');
    expect(home.digest()).toBeNull();
    clock += 61 * 60_000;
    expect(home.digest()!.text).toContain('finished');
    // Nothing new: no digest.
    clock += 61 * 60_000;
    expect(home.digest()).toBeNull();
  });
});

describe('app dashboards in Home (D18.9)', () => {
  it("builds them in Home's own chat, with no project and sources that name theirs", async () => {
    await home.dashboard({});
    await home.idle();
    const session = [...provider.sessions.values()].find((s) => s.options.env?.STRUKT_PROCESS === 'home')!;
    expect(session.options.instructions).toContain('App dashboards (Home › Dashboards) span projects');
    expect(session.options.instructions).toContain('projectId null');
    expect(session.options.instructions).not.toContain('You are the chat of the project');
    expect(session.received.at(-1)!.text).toContain('<dashboard app="true">');
    await expect(home.dashboard({ dashboardId: 'nope' })).rejects.toThrow(/no dashboard called nope/);
  });
});

describe('the project chat', () => {
  it('is Home scoped to one project: its own chapters, cards, snapshot and usage', async () => {
    const chat = home.project(web);
    expect(home.project(web)).toBe(chat);
    const settle = async () => {
      for (let i = 0; i < 400 && chat.isRunning(); i++) await new Promise((r) => setTimeout(r, 5));
      await chat.idle();
    };
    await chat.send({ text: 'Start working on the failed staging build' });
    await settle();

    const session = [...provider.sessions.values()].find(
      (s) => s.options.env?.STRUKT_PROCESS === 'project-chat',
    )!;
    expect(session.options.instructions).toContain('You are the chat of the project web');
    const sent = session.received[0]!.text;
    expect(sent).toContain('Project: web (harbor/apps/web)');
    expect(sent).toContain('"Yearly price shown as monthly"');
    expect(sent).toContain('AI cost: today $0.00');
    expect(sent).not.toContain('Reviews waiting');

    // The Ready to create card is the chat's, in this project, and nothing exists yet.
    const card = chat.timeline().actions.find((a) => a.kind === 'create_space')!;
    expect(card.input).toMatchObject({ projectId: web, title: 'Pricing toggle' });
    expect(home.timeline().actions).toEqual([]);
    expect(home.needsYou().home).toEqual([]);
    expect(home.timeline().chapters).toEqual([]);
    expect(chat.timeline().chapters).toHaveLength(1);
    expect(core.spaces.list({})).toHaveLength(1);
    await expect(home.confirm({ actionId: card.id })).rejects.toThrow(/no longer exists/);
    const done = await chat.confirm({ actionId: card.id, start: 'start' });
    expect(done.status).toBe('done');
    expect(calls.find((c) => c.path === 'spaces.create')!.input).toMatchObject({ projectId: web });

    // Its turns count toward the project's setup, as "Project chat".
    const turn = core.calls.list({ kinds: ['turn'] }).find((c) => c.purpose === 'setup:chat')!;
    expect(turn).toMatchObject({ name: 'Project chat', projectId: web, spaceId: null });

    // Explore this server: a message that reads the tool list and calls nothing.
    await chat.explore({ server: 'docs' });
    await settle();
    const last = session.received.at(-1)!.text;
    expect(last).toContain('<explore server="docs">');
    expect(last.endsWith('Explore the docs server.')).toBe(true);
    await expect(home.explore({ server: 'docs' })).rejects.toThrow(/project chat/);
  });
});

describe("a chat's provider, model and effort", () => {
  it('starts on the settings, switches model and effort for the open chapter, and refuses unknown ones', async () => {
    const before = await home.modelChoice();
    expect(before).toMatchObject({ provider: 'fake', model: 'fake-large', effortSupported: true });
    expect(before.providers).toEqual([{ id: 'fake', label: 'Fake agent' }]);
    await home.send({ text: 'hello' });
    await untilIdle();
    const after = await home.setModel({ model: 'fake-small' });
    expect(after.model).toBe('fake-small');
    expect(home.store.openChapter()?.model).toBe('fake-small');
    await expect(home.setModel({ model: 'nope' })).rejects.toThrow(/has no model nope/);
    await expect(home.setModel({ model: 'fake-small', effort: 'high' })).rejects.toThrow(
      /doesn't take effort/,
    );
    await home.setModel({ model: 'fake-large', effort: 'low' });
    expect(home.store.openChapter()).toMatchObject({ model: 'fake-large', effort: 'low' });
  });

  it("starts a project's chat on the project's own model, not the app's", async () => {
    core.settings.set({ key: 'ai.model', value: 'fake-small', scope: { scope: 'project', id: web } });
    expect((await home.project(web).modelChoice()).model).toBe('fake-small');
    expect((await home.modelChoice()).model).toBe('fake-large');
  });

  it('moves to another provider in a new chapter that carries the last messages', async () => {
    const other = createFakeProvider({ id: 'other', script: homeScript });
    core.ai.registry.register(
      { kind: 'agent', id: 'other', displayName: 'Other agent', auth: 'none', tested: true },
      other,
    );
    await home.send({ text: 'hello there' });
    await untilIdle();
    const first = home.store.openChapter()!;
    const choice = await home.setProvider({ provider: 'other' });
    expect(choice.provider).toBe('other');
    const next = home.store.openChapter()!;
    expect(next.id).not.toBe(first.id);
    expect(next.handover).toContain('hello there');
    await expect(home.setProvider({ provider: 'missing' })).rejects.toThrow(/no AI provider/);
  });

  it('starts dashboard building in a fresh chapter, keeping the chat you were having', async () => {
    await home.send({ text: 'hello' });
    await untilIdle();
    const first = home.store.openChapter()!;
    await home.dashboard({});
    await untilIdle();
    expect(home.store.openChapter()!.id).not.toBe(first.id);
    expect(home.store.openChapter()!.title).toBe('Dashboards');
  });
});
