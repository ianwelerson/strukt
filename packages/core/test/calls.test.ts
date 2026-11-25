import { openDatabase, type Database } from '@strukt/db';
import {
  ProviderRegistry,
  requestJson,
  setHttpCallRecorder,
  trackCall,
  type AgentEvent,
} from '@strukt/providers';
import { createFakeProvider, createFakeSmallModel, type FakeScript } from '@strukt/providers/testing';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCalls, createCore, trackedSmall, type Core } from '../src';

let tmp: string;
let database: Database;
let core: Core;

async function waitFor<T>(fn: () => T | undefined | false, ms = 3000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function setup(script?: FakeScript, extra: Partial<Parameters<typeof createFakeProvider>[0]> = {}) {
  database = openDatabase({ file: ':memory:' });
  const fake = createFakeProvider({
    id: 'claude',
    displayName: 'Claude',
    ...(script ? { script } : {}),
    ...extra,
  });
  const small = createFakeSmallModel();
  const registry = new ProviderRegistry()
    .register({ kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'none', tested: true }, fake)
    .register({ kind: 'small_model', id: small.id, displayName: 'Small', auth: 'none', tested: true }, small);
  core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } } });
  const project = core.projects.create({ repoPath: tmp, name: 'web' });
  return core.spaces.create({
    projectId: project.id,
    title: 'Yearly price',
    branch: 'b',
    base: 'main',
    worktreePath: tmp,
  });
}

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-calls-'));
});
afterEach(async () => {
  await core?.shutdown();
  database?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('call tracking', () => {
  it('records each turn and tool call with timing, tokens, cost and outcome', async () => {
    const space = setup();
    await core.ai.runtime.send(space.id, { text: 'Show the yearly price' });
    await waitFor(() => !core.ai.runtime.isRunning(space.id));
    const rows = core.calls.list({ spaceId: space.id });
    const turn = rows.find((r) => r.kind === 'turn')!;
    expect(turn).toMatchObject({ service: 'claude', outcome: 'ok', purpose: 'space' });
    expect(turn.endedAt).toBeGreaterThanOrEqual(turn.startedAt);
    expect(turn.firstByteMs).not.toBeNull();
    expect(Object.keys(turn.usage).length).toBeGreaterThan(0);
    expect(turn.costUsd).toBeGreaterThan(0);
    const tool = rows.find((r) => r.kind === 'tool')!;
    expect(tool).toMatchObject({ name: 'Read README.md', outcome: 'ok', turnId: turn.turnId });

    // The Live flow shows Claude as used by the space, live for a few seconds after.
    const flow = core.calls.flow();
    const claude = flow.services.find((s) => s.service === 'claude')!;
    expect(claude).toMatchObject({ label: 'Claude API', calls: 1, running: 0, usedBy: [space.id] });
    expect(flow.links).toEqual([{ from: space.id, service: 'claude', live: true, calls: 1 }]);
    expect(flow.spaces[0]).toMatchObject({ spaceId: space.id, turns: 1, lastTool: 'Read README.md' });
  });

  it('shows MCP tools as their own service and what a space runs right now', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const script: FakeScript = async function* () {
      yield { type: 'tool_use', id: 'm1', name: 'mcp__docs__search', input: { q: 'x' } } as AgentEvent;
      await held;
      yield { type: 'tool_result', toolUseId: 'm1', ok: false, output: 'no index' } as AgentEvent;
      yield { type: 'text', text: 'done' } as AgentEvent;
    };
    const space = setup(script);
    await core.ai.runtime.send(space.id, { text: 'look it up' });
    const live = await waitFor(() => {
      const f = core.calls.flow();
      return f.services.find((s) => s.service === 'mcp:docs') && f;
    });
    const docs = live.services.find((s) => s.service === 'mcp:docs')!;
    expect(docs).toMatchObject({ label: 'docs', kind: 'mcp', running: 1 });
    expect(live.spaces[0]!.running.map((r) => [r.kind, r.name])).toEqual(
      expect.arrayContaining([
        ['turn', 'turn'],
        ['mcp', 'search'],
      ]),
    );
    release();
    await waitFor(() => !core.ai.runtime.isRunning(space.id));
    const mcp = core.calls.list({ kinds: ['mcp'] })[0]!;
    expect(mcp).toMatchObject({ outcome: 'error', error: 'no index' });
    expect(core.calls.flow().services.find((s) => s.service === 'mcp:docs')!.errors).toBe(1);
  });

  it("records Strukt's own small-model calls apart from the space's work", async () => {
    const space = setup();
    await core.ai.runtime.send(space.id, { text: 'hello' });
    await waitFor(() => !core.ai.runtime.isRunning(space.id));
    await core.ai.chapters.draftHandover({ spaceId: space.id });
    const own = core.calls.list({ kinds: ['model'] })[0]!;
    expect(own).toMatchObject({ purpose: 'strukt', name: 'handover', spaceId: space.id, outcome: 'ok' });
  });

  it('records calls of a wrapped small model with their purpose, project and space', async () => {
    database = openDatabase({ file: ':memory:' });
    const calls = createCalls(database);
    const small = createFakeSmallModel(() => '{}');
    const wrapped = trackedSmall(small, calls, {
      name: 'repo settings',
      purpose: 'setup:repo',
      projectId: 'p1',
    })!;
    expect(wrapped.model).toBe(small.model);
    await wrapped.complete({ system: 's', prompt: 'p' });
    expect(small.requests).toHaveLength(1);
    expect(calls.list()[0]).toMatchObject({
      kind: 'model',
      name: 'repo settings',
      purpose: 'setup:repo',
      projectId: 'p1',
      outcome: 'ok',
    });
    expect(trackedSmall(undefined, calls, { name: 'x' })).toBeUndefined();
    core = createCore(database);
  });

  it('records a failed call with its message, redacted, and closes stale ones on start', async () => {
    database = openDatabase({ file: ':memory:' });
    const calls = createCalls(database);
    await expect(
      trackCall(calls, { kind: 'api', service: 'github', name: 'GET /pulls' }, async () => {
        throw new Error('401 for token=ghp_abcdefghijklmnopqrstuvwxyz0123');
      }),
    ).rejects.toThrow();
    const row = calls.list()[0]!;
    expect(row).toMatchObject({ outcome: 'error', purpose: 'strukt' });
    expect(row.error).not.toContain('ghp_');
    calls.start({ kind: 'api', service: 'linear', name: 'sync' });
    const again = createCalls(database);
    expect(again.list({ kinds: ['api'] }).map((r) => r.outcome)).toEqual(['interrupted', 'error']);
    core = createCore(database);
  });

  it('reports usage per provider, model, project and space, with Strukt’s own calls apart', async () => {
    const space = setup();
    await core.ai.runtime.send(space.id, { text: 'Show the yearly price' });
    await waitFor(() => !core.ai.runtime.isRunning(space.id));
    await core.ai.chapters.draftHandover({ spaceId: space.id });
    const rate = { service: 'claude', limit: 'tokens per minute', used: 0.38, source: 'API headers' };
    core.calls.rateLimit?.({ ...rate, at: Date.now() });

    const report = await core.usage.report({ period: 'today' });
    const turnCost = core.calls.list({ kinds: ['turn'] })[0]!.costUsd;
    expect(report.costUsd).toBeGreaterThanOrEqual(turnCost);
    expect(report.tokens).toBeGreaterThan(0);
    expect(report.byProvider.map((p) => p.service)).toContain('claude');
    expect(report.byModel[0]).toMatchObject({ model: 'fake-large', price: { input: 1 } });
    expect(report.byModel.reduce((n, m) => n + m.costUsd, 0)).toBeCloseTo(report.costUsd);
    expect(report.bySpace).toEqual([expect.objectContaining({ spaceId: space.id, costUsd: turnCost })]);
    expect(report.byProject).toEqual([expect.objectContaining({ projectId: space.projectId })]);
    // The handover is Strukt's own work, apart from the space's.
    expect(report.tree.strukt.items).toEqual([expect.objectContaining({ kind: 'handover' })]);
    expect(report.tree.you.costUsd + report.tree.onItsOwn.costUsd).toBeCloseTo(report.costUsd);
    expect(report.rateLimits[0]).toMatchObject(rate);

    // A week ago is outside today but inside 7 days.
    const before = core.calls.start({
      kind: 'model',
      service: 'claude',
      name: 'title',
      at: Date.now() - 3 * 864e5,
    });
    before.end({ outcome: 'ok', costUsd: 1 });
    expect((await core.usage.report({ period: 'today' })).costUsd).toBeCloseTo(report.costUsd);
    expect((await core.usage.report({ period: 'week' })).costUsd).toBeCloseTo(report.costUsd + 1);
  });

  it('keeps reasoning, a subagent’s nested steps and an edit’s diff in the timeline', async () => {
    const diff = { file: 'a.ts', hunks: [{ old: 'x', new: 'y' }], added: 1, removed: 1 };
    const space = setup(function* () {
      yield { type: 'reasoning', text: 'Look at the table first.' };
      yield { type: 'tool_use', id: 'task1', name: 'Task', input: { description: 'Find prices' } };
      yield { type: 'reasoning', text: 'Search.', parentId: 'task1' };
      yield { type: 'tool_use', id: 'g1', name: 'Grep', input: { pattern: 'price' }, parentId: 'task1' };
      yield { type: 'tool_result', toolUseId: 'g1', ok: true, output: 'a.ts', parentId: 'task1' };
      yield { type: 'tool_result', toolUseId: 'task1', ok: true, output: 'In a.ts.' };
      yield { type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: 'a.ts' }, diff };
      yield { type: 'tool_result', toolUseId: 'e1', ok: true, output: 'ok' };
      yield { type: 'text', text: 'Done.' };
      yield { type: 'result', ok: true, reason: 'done', usage: {}, durationMs: 1 };
    });
    await core.ai.runtime.send(space.id, { text: 'Change the price' });
    await waitFor(() => !core.ai.runtime.isRunning(space.id));
    const entries = core.ai.timeline({ spaceId: space.id }).entries;
    const kinds = entries.map((e) => [e.kind, e.data.parentId ?? null]);
    expect(kinds).toEqual([
      ['user', null],
      ['reasoning', null],
      ['tool_use', null],
      ['reasoning', 'task1'],
      ['tool_use', 'task1'],
      ['tool_result', 'task1'],
      ['tool_result', null],
      ['tool_use', null],
      ['tool_result', null],
      ['assistant', null],
    ]);
    expect(entries.find((e) => e.data.id === 'e1')!.data.diff).toEqual(diff);
  });

  it('reads a plan’s usage windows from the account after a turn, the tightest one', async () => {
    const account = {
      signedIn: true,
      source: 'CLAUDE_CODE_OAUTH_TOKEN',
      plan: 'max',
      models: [],
      windows: [
        { limit: '5-hour limit', used: 0.3 },
        { limit: 'weekly limit', used: 0.7, resetsAt: Date.now() + 864e5 },
      ],
    };
    const space = setup(undefined, { plan: { limited: true, label: 'Your plan' }, account });
    await core.ai.runtime.send(space.id, { text: 'Show the yearly price' });
    await waitFor(() => core.calls.rateLimits().length > 0);
    expect(core.calls.rateLimits()[0]).toMatchObject({
      service: 'claude',
      limit: 'weekly limit',
      used: 0.7,
      source: 'Claude account',
    });
    // The report keeps the plan and every window, not only the tightest.
    const report = await core.usage.report();
    expect(report.accounts).toEqual([
      expect.objectContaining({ service: 'claude', billing: 'plan', plan: 'max', windows: account.windows }),
    ]);
  });

  it('reads the account on request, and says a key is billed per use with no windows', async () => {
    const account = {
      signedIn: true,
      source: 'CLAUDE_CODE_OAUTH_TOKEN',
      plan: 'pro',
      models: [],
      windows: [{ key: 'five_hour', limit: '5-hour limit', used: 0.42 }],
    };
    setup(undefined, { plan: { limited: true, label: 'Your Claude plan' }, account });
    expect((await core.usage.report()).accounts[0]).toMatchObject({ plan: null, windows: [], readAt: null });
    const read = (await core.usage.report({ period: 'today', account: true })).accounts[0]!;
    expect(read).toMatchObject({ billing: 'plan', billingLabel: 'Your Claude plan', plan: 'pro' });
    expect(read.windows).toEqual(account.windows);
    expect(read.readAt).toEqual(expect.any(Number));
    await core.shutdown();
    database.close();

    setup(undefined, { plan: { limited: false, label: 'Billed per use' }, account });
    expect((await core.usage.report({ account: true })).accounts).toEqual([
      expect.objectContaining({ billing: 'per_use', plan: null, windows: [] }),
    ]);
  });

  it('groups usage the way work is organized, with what ran on its own apart', async () => {
    const space = setup();
    const at = (
      purpose: Parameters<typeof core.calls.start>[0]['purpose'],
      name: string,
      costUsd: number,
      extra: { spaceId?: string; projectId?: string } = {},
    ) =>
      core.calls
        .start({
          kind: purpose === 'dashboard' ? 'model' : 'turn',
          service: 'claude',
          name,
          purpose,
          ...extra,
        })
        .end({
          outcome: 'ok',
          costUsd,
          usage: { 'fake-large': { input: 10, output: 0, cacheRead: 0, cacheWrite: 0 } },
        });
    const projectId = space.projectId;
    at('space', 'turn', 5, { spaceId: space.id });
    at('home', 'Home', 0.6);
    // Home's own dashboard builder has no project: it counts under Home.
    at('setup:dashboard', 'Dashboard builder', 0.4);
    at('setup:dashboard', 'Dashboard builder', 2, { projectId });
    at('setup:chat', 'Project chat', 0.5, { projectId });
    // An older project chat turn reads as setup too.
    at('project', 'Dashboard builder', 0.25, { projectId });
    at('dashboard', 'dashboard reading', 0.75, { projectId });
    at('review', 'Review chat on #12', 0.3);
    at('review', 'Review chat on #13', 0.2);
    at('strukt', 'chapter name', 0.1, { spaceId: space.id });
    at('strukt', 'PR description', 0.05, { spaceId: space.id });

    const { tree, costUsd, byProject, bySpace } = await core.usage.report();
    expect(costUsd).toBeCloseTo(10.15);
    expect(tree.home.costUsd).toBeCloseTo(1);
    expect(tree.home.items.map((i) => i.kind)).toEqual(['chat', 'dashboard']);
    expect(tree.projects).toHaveLength(1);
    const p = tree.projects[0]!;
    expect(p.projectId).toBe(projectId);
    expect(p.costUsd).toBeCloseTo(8.5);
    expect(p.spaces.items).toEqual([expect.objectContaining({ spaceId: space.id, costUsd: 5 })]);
    expect(p.setup.items.map((i) => [i.kind, i.costUsd])).toEqual([
      ['dashboard', 2.25],
      ['chat', 0.5],
    ]);
    expect(p.auto.items.map((i) => [i.kind, i.costUsd])).toEqual([['dashboard', 0.75]]);
    expect(tree.review.items.map((i) => [i.kind, i.costUsd])).toEqual([['Review chat', 0.5]]);
    expect(tree.strukt.items.map((i) => i.kind)).toEqual(['chapter name', 'PR description']);
    expect(tree.you.costUsd).toBeCloseTo(5 + 1 + 2.75 + 0.5);
    expect(tree.onItsOwn.costUsd).toBeCloseTo(0.75 + 0.15);
    expect(byProject[0]!.costUsd).toBeCloseTo(p.costUsd);
    expect(bySpace).toEqual([expect.objectContaining({ spaceId: space.id, costUsd: 5 })]);

    // The project's page sums the same way: spaces, setup and what ran on its own.
    const page = await core.usage.projectReport({ projectId, period: 'week' });
    expect(page.costUsd).toBeCloseTo(p.costUsd);
    expect(page.chat.costUsd).toBeCloseTo(2.75);
    expect(page.auto.costUsd).toBeCloseTo(0.75);
  });

  it('leaves the account alone on a plan billed per use', async () => {
    const account = {
      signedIn: true,
      source: 'ANTHROPIC_API_KEY',
      plan: null,
      models: [],
      windows: [{ limit: '5-hour limit', used: 0.9 }],
    };
    const space = setup(undefined, { plan: { limited: false, label: 'Billed per use' }, account });
    await core.ai.runtime.send(space.id, { text: 'Show the yearly price' });
    await waitFor(() => !core.ai.runtime.isRunning(space.id));
    await new Promise((r) => setTimeout(r, 20));
    expect(core.calls.rateLimits()).toEqual([]);
  });

  it("reports one project's usage by day and model, with its chat, matching Activity", async () => {
    const space = setup();
    await core.ai.runtime.send(space.id, { text: 'Show the yearly price' });
    await waitFor(() => !core.ai.runtime.isRunning(space.id));
    const other = core.projects.create({ repoPath: path.join(tmp, 'other'), name: 'api' });
    // The project chat's turn: no space, the project's id and its own purpose.
    const chat = core.calls.start({
      kind: 'turn',
      service: 'claude',
      name: 'Project chat',
      purpose: 'setup:chat',
      projectId: space.projectId,
      model: 'fake-large',
    });
    chat.end({
      outcome: 'ok',
      usage: { 'fake-large': { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 } },
      costUsd: 0.5,
    });
    const elsewhere = core.calls.start({
      kind: 'turn',
      service: 'claude',
      name: 'x',
      purpose: 'project',
      projectId: other.id,
    });
    elsewhere.end({ outcome: 'ok', costUsd: 7 });
    const twoDaysAgo = core.calls.start({
      kind: 'turn',
      service: 'claude',
      name: 'Project chat',
      purpose: 'project',
      projectId: space.projectId,
      at: Date.now() - 2 * 864e5,
    });
    twoDaysAgo.end({ outcome: 'ok', costUsd: 1 });

    const week = await core.usage.projectReport({ projectId: space.projectId, period: 'week' });
    expect(week.days).toHaveLength(7);
    expect(week.days.at(-1)!.costUsd).toBeGreaterThan(0.5);
    expect(week.days.at(-3)!.costUsd).toBeCloseTo(1);
    expect(week.days.reduce((n, d) => n + d.costUsd, 0)).toBeCloseTo(week.costUsd);
    expect(week.chat.costUsd).toBeCloseTo(1.5);
    expect(week.bySpace).toEqual([expect.objectContaining({ spaceId: space.id })]);
    expect(week.byModel[0]).toMatchObject({ model: 'fake-large' });
    expect(week.costUsd).toBeCloseTo(week.bySpace[0]!.costUsd + week.chat.costUsd);
    expect((await core.usage.projectReport({ projectId: space.projectId })).days).toHaveLength(30);

    // Activity's row for the project is the same sum: spaces plus the project chat.
    const activity = await core.usage.report({ period: 'week' });
    expect(activity.byProject.find((p) => p.projectId === space.projectId)!.costUsd).toBeCloseTo(
      week.costUsd,
    );
    expect(activity.tree.projects.find((p) => p.projectId === space.projectId)!.setup.items).toEqual([
      expect.objectContaining({ kind: 'chat' }),
    ]);

    const overview = await core.projectOverview.get({ projectId: space.projectId, period: 'week' });
    expect(overview.usage.costUsd).toBeCloseTo(week.costUsd);
    expect(overview.spaces).toMatchObject({ open: 1, done: 0 });
    expect(overview.environments.map((e) => e.name)).toEqual(['Main']);
    expect(overview.workflow).toMatchObject({ id: expect.any(String), name: expect.any(String) });
    expect(overview.dashboards).toEqual([]);
    expect(overview.savedInRepo).toBeNull();
    const saved = { state: 'changes' as const, changed: ['mcp.json'], committedOn: null, committedAt: null };
    expect(
      (await core.projectOverview.get({ projectId: space.projectId }, { savedInRepo: () => saved }))
        .savedInRepo,
    ).toEqual(saved);
  });

  it("records trackers' and code hosts' HTTP calls by method and path only", async () => {
    database = openDatabase({ file: ':memory:' });
    const calls = createCalls(database);
    setHttpCallRecorder(calls);
    try {
      const ok = async () => new Response('{"ok":true}', { status: 200 });
      await requestJson({
        fetch: ok,
        url: 'https://api.github.com/repos/a/b/pulls?token=x',
        service: 'GitHub',
      });
      const fail = async () => new Response('{}', { status: 500 });
      await expect(
        requestJson({
          fetch: fail,
          url: 'https://api.linear.app/graphql',
          method: 'POST',
          service: 'Linear',
        }),
      ).rejects.toThrow();
    } finally {
      setHttpCallRecorder(undefined);
    }
    const rows = calls.list({ kinds: ['api'] });
    expect(rows.map((r) => [r.service, r.name, r.outcome])).toEqual([
      ['linear', 'POST /graphql', 'error'],
      ['github', 'GET /repos/a/b/pulls', 'ok'],
    ]);
    expect(calls.flow().services.map((x) => x.label)).toEqual(expect.arrayContaining(['GitHub', 'Linear']));
    core = createCore(database);
  });
});

describe('failed calls in the warning log', () => {
  it('logs a failed API call with its source, redacted; turns, model and tool calls stay out', () => {
    const db = openDatabase({ file: ':memory:' });
    const warns: { fields: Record<string, unknown>; msg: string }[] = [];
    const calls = createCalls(db, {
      now: () => 1_000,
      log: {
        warn: (fields: Record<string, unknown>, msg: string) => void warns.push({ fields, msg }),
      } as never,
    });
    calls
      .start({ kind: 'api', service: 'linear', name: 'GET /issues' })
      .end({ outcome: 'error', error: '401 from https://api.example.com/issues?token=abc123secret' });
    calls.start({ kind: 'turn', service: 'claude', name: 'turn' }).end({ outcome: 'error', error: 'x' });
    calls.start({ kind: 'model', service: 'claude', name: 'title' }).end({ outcome: 'error', error: 'x' });
    calls.start({ kind: 'tool', service: 'local', name: 'Bash' }).end({ outcome: 'error', error: 'x' });
    calls.start({ kind: 'api', service: 'linear', name: 'GET /issues' }).end({ outcome: 'ok' });
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatchObject({
      msg: 'API call failed',
      fields: { source: 'linear', call: 'GET /issues' },
    });
    expect(String(warns[0]!.fields.reason)).toMatch(/^401 from/);
    expect(JSON.stringify(warns)).not.toContain('abc123secret');
    db.close();
  });
});
