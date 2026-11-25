/**
 * Travel mode and resilience (D16): offline detection, held turns, the Outbox, low-bandwidth
 * rules, Get ready to travel and usage limits. Offline is simulated with a probe the test
 * controls; nothing reaches the network.
 */
import { openDatabase, outbox as outboxTable, eq } from '@strukt/db';
import {
  createFakeCodeHost,
  createFakeProvider,
  createFakeTracker,
  defaultFakeScript,
  type FakeProvider,
} from '@strukt/providers/testing';
import { StruktError } from '@strukt/shared';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CARRY_ON_TEXT,
  checkDependencies,
  createConnectivity,
  createLimits,
  createOutbox,
  LOW_BANDWIDTH_RULES,
  ticketMarkdown,
} from '../src';
import { makeFixture, waitFor, waitForAsync, type Fixture } from './fixture';

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

/** A connection the test switches: `net.up = false` is a plane without Wi-Fi. */
function network() {
  const net = { up: true, probes: 0 };
  return { net, probe: async () => (net.probes++, net.up) };
}

async function setup(opts: { tracker?: boolean; plan?: { limited: boolean; label: string } } = {}) {
  const { net, probe } = network();
  const host = createFakeCodeHost();
  const tracker = createFakeTracker({
    id: 'linear',
    displayName: 'Linear',
    items: [
      {
        key: 'HBR-12',
        title: 'Yearly price',
        status: 'st-todo',
        description: 'Show the yearly price per month.',
        comments: [{ author: 'mara', body: 'Round to whole euros.' }],
        blockedBy: ['HBR-9'],
      },
      { key: 'HBR-9', title: 'Price table', status: 'st-done' },
    ],
  });
  let planned: FakeProvider | undefined;
  f = await makeFixture({
    codeHost: host,
    providers: (r) => {
      if (opts.tracker)
        r.register(
          { kind: 'tracker', id: 'linear', displayName: 'Linear', auth: 'none', tested: true },
          tracker,
        );
      if (opts.plan) {
        planned = createFakeProvider({ id: 'planned', displayName: 'Planned agent', plan: opts.plan });
        r.register(
          { kind: 'agent', id: 'planned', displayName: 'Planned agent', auth: 'none', tested: true },
          planned,
        );
      }
    },
    core: () => ({ connectivityProbe: probe }),
  });
  if (opts.plan) f.core.settings.set({ key: 'ai.provider', value: 'planned' });
  const goOffline = async () => {
    net.up = false;
    await f!.core.travel.connectivity.check();
    expect(f!.core.travel.offline()).toBe(true);
  };
  const comeBack = async () => {
    net.up = true;
    await f!.core.travel.connectivity.check();
    await f!.core.travel.connectivity.check();
    expect(f!.core.travel.offline()).toBe(false);
  };
  return { fx: f, host, tracker, net, goOffline, comeBack, planned };
}

const remoteHas = async (fx: Fixture, branch: string) =>
  (
    await fx.run(fx.remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).catch(() => '')
  ).trim();

describe('connectivity', () => {
  it('goes offline on one failed check and back after two passing ones', async () => {
    const database = openDatabase({ file: ':memory:' });
    const { net, probe } = network();
    let now = 1_000_000;
    const c = createConnectivity({ database, probe, now: () => now });
    expect(c.due(now)).toBe(true);
    await c.check();
    expect(c.online()).toBe(true);
    expect(c.due(now + 10_000)).toBe(false);
    expect(c.due(now + 30_000)).toBe(true);

    net.up = false;
    now += 30_000;
    await c.check();
    expect(c.offline()).toBe(true);

    // An unstable link: one pass isn't enough.
    net.up = true;
    now += 30_000;
    await c.check();
    expect(c.offline()).toBe(true);
    // The second check comes sooner than 30 s.
    expect(c.due(now + 5_000)).toBe(true);
    now += 5_000;
    await c.check();
    expect(c.online()).toBe(true);
    const types = database.events.list({ types: ['travel.offline', 'travel.online'] }).map((e) => e.type);
    expect(types).toEqual(['travel.offline', 'travel.online']);
    expect(database.events.last(['travel.online'])!.data).toEqual({ offlineForMs: 35_000 });
    database.close();
  });

  it('checks at once when a call can’t reach its host, and counts timeouts', async () => {
    const database = openDatabase({ file: ':memory:' });
    const { probe } = network();
    let now = 0;
    const c = createConnectivity({ database, probe, now: () => now });
    await c.check();
    now = 1000;
    expect(c.due(now)).toBe(false);
    c.report('unreachable');
    expect(c.suspect()).toBe(true);
    expect(c.due(now)).toBe(true);
    await c.check();
    expect(c.suspect()).toBe(false);
    c.report('timeout');
    c.report('timeout');
    expect(c.status().timeouts).toBe(2);
    now += 11 * 60_000;
    expect(c.status().timeouts).toBe(0);
    database.close();
  });

  it('counts a call that got through as online, even when the check address is blocked', async () => {
    const database = openDatabase({ file: ':memory:' });
    const { net, probe } = network();
    let now = 0;
    const c = createConnectivity({ database, probe, now: () => now });
    // The check's address is blocked on this network.
    net.up = false;
    await c.check();
    expect(c.offline()).toBe(true);
    // A provider call gets through: online at once.
    now = 1000;
    c.report('ok');
    expect(c.online()).toBe(true);
    // The check fails again soon after, but a call just worked: still online.
    now = 31_000;
    await c.check();
    expect(c.online()).toBe(true);
    // With no call through for a while, a failed check counts again.
    now = 31_000 + 2 * 30_000;
    await c.check();
    expect(c.offline()).toBe(true);
    database.close();
  });

  it('counts as online and never checks without a probe', async () => {
    const database = openDatabase({ file: ':memory:' });
    const c = createConnectivity({ database });
    expect(c.due(0)).toBe(false);
    expect((await c.check()).online).toBe(true);
    database.close();
  });
});

describe('offline on a plane', () => {
  it('keeps local work going; the PR you asked for waits in the Outbox until you send it', async () => {
    const { fx, host, goOffline, comeBack } = await setup();
    const { core, spaceId } = fx;
    await fx.commit('price.ts', 'export const yearly = 990;\n', 'Show the yearly price per month');
    await goOffline();

    // Local work: the checks run in the worktree with no connection.
    const run = await core.checks.start(spaceId);
    await core.checks.idle();
    expect(core.checks.get({ runId: run.id }).status).toBe('passed');

    // Your message waits; no turn starts.
    const sent = await core.ai.runtime.send(spaceId, { text: 'Tidy the naming' });
    expect(sent.waiting).toMatchObject({ text: 'Tidy the naming' });
    expect(core.ai.runtime.isRunning(spaceId)).toBe(false);
    expect(core.ai.runtime.state(spaceId)).toMatchObject({
      hold: { reason: 'offline' },
      waiting: [{ text: 'Tidy the naming' }],
    });
    expect(await core.ai.runtime.releaseHeld()).toEqual([]);

    // You ask for the draft PR: it waits, nothing is pushed or opened.
    const view = await core.prs.open({ spaceId, title: 'Yearly price', body: '## What changed\nX.\n' });
    expect(view.pr).toBeNull();
    expect(view.outbox).toMatchObject([
      { kind: 'open_pr', state: 'waiting', title: 'Open a draft PR: Yearly price' },
    ]);
    expect(view.next).toMatch(/^Waiting in the Outbox: Open a draft PR/);
    expect(view.actions).not.toContain('open');
    // Asked again: still one item.
    await core.prs.open({ spaceId, title: 'Yearly price v2', body: '## What changed\nY.\n' });
    expect(core.outbox.list()).toHaveLength(1);
    expect(core.outbox.list()[0]!.title).toBe('Open a draft PR: Yearly price v2');
    expect(host.calls).toEqual([]);
    expect(await remoteHas(fx, 'feat-x')).toBe('');
    // Sending while still offline is refused.
    const item = core.outbox.list()[0]!;
    await expect(core.outbox.send({ id: item.id })).rejects.toThrow(/still offline/);

    // Back online: held messages go by themselves, the Outbox never does.
    await comeBack();
    expect(await core.ai.runtime.releaseHeld()).toEqual([spaceId]);
    await waitFor(
      () => !core.ai.runtime.isRunning(spaceId) && core.ai.runtime.state(spaceId).waiting.length === 0,
    );
    expect(fx.fake.sessions.size).toBe(1);
    expect([...fx.fake.sessions.values()][0]!.received[0]!.text).toBe('Tidy the naming');
    expect(host.calls).toEqual([]);
    expect(core.outbox.get(item.id).state).toBe('waiting');

    // You send it: checks, the push and the draft PR, exactly once.
    const done = await core.outbox.send({ id: item.id });
    expect(done.state).toBe('sent');
    expect(host.prs).toHaveLength(1);
    expect(host.prs[0]).toMatchObject({ draft: true, title: 'Yearly price v2' });
    expect(await remoteHas(fx, 'feat-x')).toBe(await fx.head());
    expect((await core.outbox.send({ id: item.id })).state).toBe('sent');
    expect(host.calls.filter((c) => c.method === 'createDraftPr')).toHaveLength(1);
    expect((await core.prs.view({ spaceId })).outbox).toEqual([]);
  }, 20_000);

  it('holds pushes, mark ready and re-requests too, each one once', async () => {
    const { fx, host, goOffline, comeBack } = await setup();
    const { core, spaceId } = fx;
    await fx.commit('a.ts', 'a\n');
    await core.prs.open({ spaceId, title: 'A', body: '## What changed\nA.\n' });
    expect(host.prs[0]!.draft).toBe(true);
    await goOffline();
    await core.prs.markReady({ spaceId });
    await core.prs.markReady({ spaceId });
    const pushed = await core.pushes.pushOrHold({ spaceId });
    expect(pushed).toMatchObject({ queued: { kind: 'push', title: 'Push feat-x' } });
    expect(
      core.outbox
        .list()
        .map((i) => i.kind)
        .sort(),
    ).toEqual(['mark_ready', 'push']);
    expect(host.calls.map((c) => c.method)).not.toContain('markReady');
    await comeBack();
    const ready = core.outbox.list().find((i) => i.kind === 'mark_ready')!;
    // Two Sends at once: the second finds it taken.
    const [a, b] = await Promise.allSettled([
      core.outbox.send({ id: ready.id }),
      core.outbox.send({ id: ready.id }),
    ]);
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected']);
    expect(host.calls.filter((c) => c.method === 'markReady')).toHaveLength(1);
    expect(host.prs[0]!.draft).toBe(false);
    // Discard drops one without sending it.
    const push = core.outbox.list().find((i) => i.kind === 'push')!;
    expect(core.outbox.discard({ id: push.id }).state).toBe('discarded');
    expect(core.outbox.count()).toBe(0);
  }, 20_000);

  it('moves a tracker status only when you send it', async () => {
    const { fx, tracker, goOffline, comeBack } = await setup({ tracker: true });
    const { core } = fx;
    await core.integrations.connect({ providerId: 'linear', method: 'none' });
    await core.work.sync();
    await goOffline();
    const moved = await core.work.moveStatus({ workItemId: 'linear:HBR-12', statusId: 'st-progress' });
    expect(moved).toMatchObject({
      status: { id: 'st-todo' },
      queued: { kind: 'status_move', title: 'Move HBR-12 to In Progress' },
    });
    expect(tracker.calls.filter((c) => c.startsWith('setStatus'))).toEqual([]);
    await comeBack();
    await core.outbox.send({ id: moved.queued!.id });
    expect(tracker.calls.filter((c) => c.startsWith('setStatus'))).toHaveLength(1);
    expect(core.work.board().cards.find((c) => c.key === 'HBR-12')).toMatchObject({ statusType: 'started' });
  });

  it('sends a held message anyway when you ask, and a turn that gets through ends offline', async () => {
    const { fx, goOffline } = await setup();
    const { core, spaceId } = fx;
    await goOffline();
    const { waiting } = await core.ai.runtime.send(spaceId, { text: 'Fix the typo', fromYou: true });
    expect(waiting).not.toBeNull();
    expect(core.ai.runtime.state(spaceId).hold).toEqual({ reason: 'offline' });
    // Send anyway: the check may be wrong (a blocked address). It goes now.
    core.ai.runtime.sendNow(spaceId, waiting!.id);
    await waitFor(
      () => core.ai.runtime.isRunning(spaceId) || core.ai.runtime.state(spaceId).waiting.length === 0,
    );
    await waitFor(() => !core.ai.runtime.isRunning(spaceId));
    expect(core.ai.runtime.state(spaceId).waiting).toEqual([]);
    // It got through, so the connection counts as back.
    expect(core.travel.offline()).toBe(false);
  });

  it('carries on after a connection that dropped during a turn', async () => {
    const { fx, comeBack, net } = await setup();
    const { core, spaceId } = fx;
    // The agent's call fails like a dropped connection.
    const failing = createFakeProvider({
      id: 'flaky',
      script: async function* (turn) {
        if (turn.session.turns === 1) throw new Error('fetch failed: ECONNRESET');
        yield* defaultFakeScript(turn);
      },
    });
    fx.registry.register(
      { kind: 'agent', id: 'flaky', displayName: 'Flaky', auth: 'none', tested: true },
      failing,
    );
    core.settings.set({ key: 'ai.provider', value: 'flaky' });
    await core.ai.runtime.send(spaceId, { text: 'Start' });
    await waitFor(
      () => !core.ai.runtime.isRunning(spaceId) && core.ai.runtime.state(spaceId).waiting.length === 1,
    );
    expect(core.ai.runtime.state(spaceId).waiting[0]!.text).toBe(CARRY_ON_TEXT.offline);
    // The failed call asks for a check; until it runs, the space is held.
    expect(core.travel.connectivity.suspect()).toBe(true);
    expect(await core.ai.runtime.releaseHeld()).toEqual([]);
    net.up = false;
    await core.travel.connectivity.check();
    await comeBack();
    expect(await core.ai.runtime.releaseHeld()).toEqual([spaceId]);
    await waitFor(
      () => !core.ai.runtime.isRunning(spaceId) && core.ai.runtime.state(spaceId).waiting.length === 0,
    );
  });
});

describe('the Outbox', () => {
  it('asks before sending again what was being sent when Strukt stopped', async () => {
    const database = openDatabase({ file: ':memory:' });
    let sends = 0;
    const first = createOutbox({ database, offline: () => false });
    const item = first.hold({
      kind: 'mark_ready',
      key: 'mark_ready:s1',
      title: 'Mark #1 ready',
      payload: {},
    });
    database.db.update(outboxTable).set({ state: 'sending' }).where(eq(outboxTable.id, item.id)).run();
    // A restart.
    const ob = createOutbox({ database, offline: () => false });
    ob.register('mark_ready', async () => void sends++);
    expect(ob.get(item.id)).toMatchObject({ state: 'unsure', action: 'again' });
    await expect(ob.send({ id: item.id })).rejects.toThrow(/may have gone already/);
    expect(sends).toBe(0);
    expect((await ob.send({ id: item.id, again: true })).state).toBe('sent');
    expect(sends).toBe(1);
    database.close();
  });

  it('keeps an item waiting when the connection drops again, and marks a refusal failed', async () => {
    const database = openDatabase({ file: ':memory:' });
    const ob = createOutbox({ database, offline: () => false });
    let fail: Error | null = null;
    ob.register('wrap_up_note', async () => {
      if (fail) throw fail;
    });
    const item = ob.hold({ kind: 'wrap_up_note', key: 'h:1', title: 'Post', payload: {} });
    fail = new StruktError('UNAVAILABLE', 'offline', { details: { offline: true } });
    expect((await ob.send({ id: item.id })).state).toBe('waiting');
    fail = new Error('Linear refused: no access.');
    const failed = await ob.send({ id: item.id });
    expect(failed).toMatchObject({
      state: 'failed',
      lastError: 'Linear refused: no access.',
      action: 'again',
    });
    fail = null;
    expect((await ob.send({ id: item.id, again: true })).state).toBe('sent');
    expect(database.events.list({ types: ['outbox.sent'] })).toHaveLength(1);
    database.close();
  });
});

describe('low-bandwidth mode', () => {
  it('is yours to switch, needs Travel mode, and keeps agents local', async () => {
    const { fx } = await setup();
    const { core, spaceId } = fx;
    expect(() => core.travel.setLowBandwidth({ on: true })).toThrow(/Turn on Travel mode/);
    core.settings.set({ key: 'features.travel', value: true });
    expect(core.travel.setLowBandwidth({ on: true }).mode).toBe('low_bandwidth');
    expect(core.travel.toolLimit({ tool: 'WebFetch' })).toMatch(/Low-bandwidth mode is on/);
    expect(core.travel.toolLimit({ tool: 'mcp__browser__navigate' })).toMatch(/Low-bandwidth/);
    expect(core.travel.toolLimit({ tool: 'Bash' })).toBeNull();

    // The next turn starts with the rules, once.
    await core.ai.runtime.send(spaceId, { text: 'Go on' });
    await waitFor(() => !core.ai.runtime.isRunning(spaceId));
    await core.ai.runtime.send(spaceId, { text: 'More' });
    await waitFor(() => !core.ai.runtime.isRunning(spaceId));
    const received = [...fx.fake.sessions.values()][0]!.received.map((m) => m.text);
    expect(received[0]).toBe(`${LOW_BANDWIDTH_RULES}\n\nGo on`);
    expect(received[1]).toBe('More');
    // The guard refuses web tools in sessions.
    const requirement = fx.fake.started[0]!.toolPermit!;
    expect(requirement.check({ tool: 'WebSearch', input: {}, id: '1' })).toMatchObject({ decision: 'deny' });
    expect(requirement.check({ tool: 'Read', input: {}, id: '2' })).toMatchObject({ decision: 'allow' });

    core.travel.setLowBandwidth({ on: false });
    await core.ai.runtime.send(spaceId, { text: 'Last' });
    await waitFor(() => !core.ai.runtime.isRunning(spaceId));
    expect([...fx.fake.sessions.values()][0]!.received.at(-1)!.text).toMatch(
      /^Strukt: low-bandwidth mode is off again/,
    );
  });

  it('offers itself when calls start timing out, until you say not now', async () => {
    const { fx } = await setup();
    const { core } = fx;
    core.settings.set({ key: 'features.travel', value: true });
    for (let i = 0; i < 3; i++) core.travel.connectivity.report('timeout');
    expect(core.travel.suggestion()).toMatchObject({ kind: 'low_bandwidth' });
    core.travel.dismissSuggestion();
    expect(core.travel.suggestion()).toBeNull();
  });

  it("doesn't wait on CI, and requirements stay open", async () => {
    const { fx, host } = await setup();
    const { core, spaceId } = fx;
    await fx.commit('a.ts', 'a\n');
    await core.prs.open({ spaceId, title: 'A', body: '## What changed\nA.\n' });
    core.settings.set({ key: 'features.travel', value: true });
    core.travel.setLowBandwidth({ on: true });
    host.calls.length = 0;
    await core.workflows.setForSpace({ spaceId, workflowId: 'ship-draft-pr' });
    // Jump to Verify, the CI wait.
    fx.database.sqlite
      .prepare("update space_workflows set data = json_set(data, '$.phase', 4) where space_id = ?")
      .run(spaceId);
    const state = await core.workflows.check({ spaceId });
    expect(state.next).toMatch(/Low-bandwidth mode: CI isn't waited on/);
    expect(host.calls.map((c) => c.method)).not.toContain('prStatus');
  });
});

describe('get ready to travel', () => {
  it('saves the ticket, checks dependencies and the base, and reports each one', async () => {
    const { fx, goOffline } = await setup({ tracker: true });
    const { core, spaceId, worktree, database } = fx;
    database.sqlite
      .prepare(
        'update spaces set ticket = json(\'{"provider":"linear","id":"HBR-12","key":"HBR-12"}\') where id = ?',
      )
      .run(spaceId);
    writeFileSync(path.join(worktree, 'package.json'), '{}');
    const report = await core.travel.prepare.run();
    expect(report.ok).toBe(false);
    expect(report.spaces).toHaveLength(1);
    const items = Object.fromEntries(report.spaces[0]!.items.map((i) => [i.check, i]));
    expect(items.ticket).toMatchObject({
      ok: true,
      text: 'Saved HBR-12 with 1 comment to .strukt/local/ticket.md.',
    });
    expect(items.dependencies).toMatchObject({ ok: false });
    expect(items.base).toMatchObject({ ok: true });
    expect(items.references).toMatchObject({ ok: null });
    const saved = readFileSync(path.join(worktree, '.strukt', 'local', 'ticket.md'), 'utf8');
    expect(saved).toMatch(/^# HBR-12: Yearly price/);
    expect(saved).toContain('Waits for: HBR-9');
    expect(saved).toContain('Round to whole euros.');
    expect(core.travel.prepare.last()).toEqual(report);
    await goOffline();
    await expect(core.travel.prepare.run()).rejects.toThrow(/offline already/);
  });

  it('tells installed dependencies from stale ones', async () => {
    const { fx } = await setup();
    const dir = fx.worktree;
    expect((await checkDependencies(dir)).ok).toBeNull();
    writeFileSync(path.join(dir, 'package.json'), '{}');
    writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
    expect((await checkDependencies(dir)).ok).toBe(false);
    mkdirSync(path.join(dir, 'node_modules'));
    writeFileSync(path.join(dir, 'node_modules', '.modules.yaml'), '{}');
    expect(await checkDependencies(dir)).toMatchObject({
      ok: true,
      text: 'Installed and up to date with pnpm-lock.yaml.',
    });
    const later = new Date(Date.now() + 60_000);
    utimesSync(path.join(dir, 'pnpm-lock.yaml'), later, later);
    expect(await checkDependencies(dir)).toMatchObject({
      ok: false,
      text: /changed after the last pnpm install/,
    });
    expect(existsSync(path.join(dir, 'node_modules'))).toBe(true);
  });

  it('writes the ticket with what it relates to', () => {
    const md = ticketMarkdown(
      {
        ref: { provider: 'linear', key: 'HBR-1', url: 'https://t.invalid/HBR-1' },
        title: 'T',
        status: { id: 's', name: 'Todo', type: 'todo' },
        blockedBy: [],
        labels: ['web'],
        children: [{ provider: 'linear', key: 'HBR-2', url: 'https://t.invalid/HBR-2', title: 'Child' }],
        updatedAt: new Date(0),
        description: '',
        comments: [],
      },
      0,
    );
    expect(md).toContain('Sub-items: HBR-2 Child (https://t.invalid/HBR-2)');
    expect(md).toContain('No description.');
    expect(md).toContain('No comments.');
  });
});

describe('usage limits', () => {
  it('waits for the reset, asks Wait or Carry on now, and carries on by itself', async () => {
    const { fx, planned } = await setup({ plan: { limited: true, label: 'Plan with limits' } });
    const { core, spaceId } = fx;
    await core.ai.runtime.send(spaceId, { text: 'Build it [limit]' });
    await waitFor(() => !core.ai.runtime.isRunning(spaceId) && core.limits.list().length === 1);
    const [limit] = core.limits.list();
    expect(limit).toMatchObject({ provider: 'planned', limit: '5-hour limit', unlimited: false });
    expect(limit!.retryAt).toBeGreaterThan(Date.now() + 59 * 60_000);
    const state = core.ai.runtime.state(spaceId);
    expect(state.hold).toMatchObject({ reason: 'usage_limit', limit: '5-hour limit' });
    expect(state.waiting.map((w) => w.text)).toEqual([CARRY_ON_TEXT.limit]);
    const card = await waitFor(() =>
      core.inbox.list({ spaceId }).find((c) => c.title === "Planned agent's 5-hour limit is used up"),
    );
    expect(card.options.map((o) => o.label)).toEqual(['Wait until it resets', 'Carry on now']);

    // Your message waits behind Strukt's carry-on.
    await core.ai.runtime.send(spaceId, { text: 'Also the docs' });
    expect(core.ai.runtime.state(spaceId).waiting.map((w) => w.text)).toEqual([
      CARRY_ON_TEXT.limit,
      'Also the docs',
    ]);
    expect(await core.ai.runtime.releaseHeld()).toEqual([]);

    // Carry on now (you upgraded): both go as one turn, and the card closes.
    core.inbox.answer({ cardId: card.id, choice: 1 });
    await waitForAsync(async () => core.limits.list().length === 0 && !core.ai.runtime.isRunning(spaceId));
    await waitFor(() => core.ai.runtime.state(spaceId).waiting.length === 0);
    const received = [...planned!.sessions.values()][0]!.received.map((m) => m.text);
    expect(received.at(-1)).toBe(`${CARRY_ON_TEXT.limit}\n\nAlso the docs`);
    expect(core.inbox.list({ spaceId }).some((c) => c.id === card.id && c.state === 'open')).toBe(false);
  });

  it('retries short rate limits on a plan billed per use, without asking', async () => {
    const { fx } = await setup({ plan: { limited: false, label: 'API key, billed per use' } });
    const { core, spaceId } = fx;
    await core.ai.runtime.send(spaceId, { text: 'Go [rate limit]' });
    await waitFor(() => !core.ai.runtime.isRunning(spaceId) && core.limits.list().length === 1);
    const [limit] = core.limits.list();
    expect(limit).toMatchObject({ limit: 'rate limit', unlimited: true, resetsAt: null });
    expect(limit!.retryAt - Date.now()).toBeLessThanOrEqual(60_000);
    await core.workflows.check({ spaceId });
    expect(core.inbox.list({ spaceId }).filter((c) => /limit/.test(c.title))).toEqual([]);
  });

  it('backs off on repeated limits with no reset time, and clears when the time comes', () => {
    const database = openDatabase({ file: ':memory:' });
    let now = 0;
    const limits = createLimits({ database, plan: () => ({ limited: false, label: '' }), now: () => now });
    expect(limits.record('claude', { limit: 'rate limit' }).retryAt).toBe(60_000);
    expect(limits.record('claude', { limit: 'rate limit' }).retryAt).toBe(120_000);
    expect(limits.record('claude', { limit: 'rate limit' }).retryAt).toBe(300_000);
    expect(limits.hold('claude')).toMatchObject({ until: 300_000 });
    now = 300_000;
    expect(limits.hold('claude')).toBeNull();
    expect(limits.tick()).toEqual(['claude']);
    expect(limits.list()).toEqual([]);
    // Billed per use, a reported reset doesn't skip the pause: 1, 2, 5, then 10 minutes, and
    // a reset later than the pause is still waited for.
    expect(limits.record('api', { limit: 'rate limit', resetsAt: now + 5_000 }).retryAt).toBe(now + 60_000);
    expect(limits.record('api', { limit: 'rate limit' }).retryAt).toBe(now + 120_000);
    expect(limits.record('api', { limit: 'rate limit' }).retryAt).toBe(now + 300_000);
    expect(limits.record('api', { limit: 'rate limit' }).retryAt).toBe(now + 600_000);
    expect(limits.record('api', { limit: 'rate limit' }).retryAt).toBe(now + 600_000);
    expect(limits.record('api', { limit: 'rate limit', resetsAt: now + 900_000 }).retryAt).toBe(
      now + 900_000,
    );
    expect(limits.hold('api')).toMatchObject({ unlimited: true });
    const limited = createLimits({ database, plan: () => undefined, now: () => now });
    expect(limited.record('other', { limit: 'weekly limit', resetsAt: 900_000 }).retryAt).toBe(930_000);
    expect(limited.record('x', { limit: 'spending limit' }).retryAt).toBe(now + 15 * 60_000);
    database.close();
  });
});
