/**
 * The agent's open_draft_pr tool (D7.8, ADR 0051): it needs the branch pushed at the space's
 * commit, asks you with the Open a draft PR? card and waits, then opens a draft through the code
 * host. Offline, your yes waits in the Outbox.
 */
import { createFakeCodeHost } from '@strukt/providers/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { hasExplanation, pushTools } from '../src';
import { makeFixture, waitFor, type Fixture } from './fixture';

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const BODY =
  '## What changed\nThe pricing page shows the yearly price per month.\n\n## How to test\n1. Open /pricing\n';

async function setup(options: { offline?: { up: boolean } } = {}) {
  const host = createFakeCodeHost();
  const net = options.offline;
  f = await makeFixture({
    codeHost: host,
    ...(net ? { core: () => ({ connectivityProbe: async () => net.up }) } : {}),
  });
  const fx = f;
  const tool = pushTools(fx.spaceId, {
    spaces: fx.core.spaces,
    checks: fx.core.checks,
    pushes: fx.core.pushes,
    hasChecks: () => true,
    approve: async () => ({ allow: true }),
    openDraft: (id, input) => fx.core.prs.agentOpenDraft(id, input),
  }).find((t) => t.name === 'open_draft_pr')!;
  /** Commits, runs Strukt's checks and pushes, as push_branch does after your yes. */
  const pushed = async () => {
    const sha = await fx.commit(
      'price.ts',
      'export const yearly = 990;\n',
      'Show the yearly price per month',
    );
    await fx.core.checks.finished((await fx.core.checks.start(fx.spaceId)).id);
    await fx.core.pushes.push({ spaceId: fx.spaceId }, 'strukt');
    return sha;
  };
  const card = () =>
    waitFor(() => fx.core.inbox.list({ spaceId: fx.spaceId }).find((c) => c.title === 'Open a draft PR?'));
  return { fx, host, tool, pushed, card };
}

describe("the agent's open_draft_pr tool", () => {
  it('refuses until the branch is pushed at its commit', async () => {
    const { fx, host, tool } = await setup();
    await fx.commit('price.ts', 'export const yearly = 990;\n');
    const r = await tool.run({ title: 'Yearly price', body: BODY });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^feat-x isn't pushed at [0-9a-f]{7} yet\. Call push_branch first/);
    expect(fx.core.inbox.list({ spaceId: fx.spaceId })).toEqual([]);
    expect(host.calls.some((c) => c.method === 'createDraftPr')).toBe(false);
  });

  it('gives the link of a PR already open for the branch instead of opening another', async () => {
    const { fx, host, tool, pushed } = await setup();
    await pushed();
    await host.createDraftPr!(
      { host: 'fakehost', owner: 'acme', name: 'web' },
      { head: 'feat-x', base: 'main', title: 'T', body: 'B' },
    );
    const r = await tool.run({ title: 'Yearly price', body: BODY });
    expect(r).toEqual({ text: 'A PR is already open for feat-x: https://fakehost.invalid/acme/web/pull/1' });
    expect(host.prs).toHaveLength(1);
    expect(fx.core.inbox.list({ spaceId: fx.spaceId })).toEqual([]);
  });

  it("asks you, then opens a draft with the agent's title and description", async () => {
    const { fx, host, tool, pushed, card } = await setup();
    await pushed();
    const call = tool.run({ title: 'Show the yearly price per month', body: BODY });
    const asked = await card();
    // The agent waits on it, so it shows at once.
    expect(asked).toMatchObject({ kind: 'confirm', blocking: true });
    expect(asked.body).toContain('feat-x into main as a draft: Show the yearly price per month');
    expect(host.calls.some((c) => c.method === 'createDraftPr')).toBe(false);
    // The Open a draft PR dialog shows what the agent asked for, to edit first.
    expect(await fx.core.prs.draft({ spaceId: fx.spaceId })).toMatchObject({
      title: 'Show the yearly price per month',
      body: BODY,
      base: 'main',
    });

    fx.core.inbox.answer({ cardId: asked.id, choice: 0 });
    const r = await call;
    expect(r.isError).toBeUndefined();
    expect(r.text).toBe(
      'Opened the draft PR: https://fakehost.invalid/acme/web/pull/1. Marking it ready, approving and merging stay with the user.',
    );
    expect(host.prs[0]).toMatchObject({
      draft: true,
      head: 'feat-x',
      base: 'main',
      title: 'Show the yearly price per month',
      body: BODY,
    });
    expect(fx.core.spaces.get(fx.spaceId).pr).toMatchObject({ key: '#1' });
    expect(host.calls.map((c) => c.method)).not.toContain('markReady');
    // Asked again, the open PR is the answer.
    expect((await tool.run({ title: 'Again', body: BODY })).text).toMatch(/^A PR is already open for feat-x/);
  });

  it('adds the What changed and How to test sections a description lacks, keeping its words', async () => {
    const { fx, host, tool, pushed, card } = await setup();
    await pushed();
    const call = tool.run({
      title: 'Yearly price',
      body: 'Shows the yearly plan as a price per month.',
      base: 'main',
    });
    fx.core.inbox.answer({ cardId: (await card()).id, choice: 0 });
    expect((await call).isError).toBeUndefined();
    const body = host.prs[0]!.body!;
    expect(hasExplanation(body)).toBe(true);
    expect(body).toMatch(
      /^## What changed\nShows the yearly plan as a price per month\.\n\n## How to test\n1\. /,
    );
  });

  it('opens nothing when you decline', async () => {
    const { fx, host, tool, pushed, card } = await setup();
    await pushed();
    const call = tool.run({ title: 'Yearly price', body: BODY });
    fx.core.inbox.answer({ cardId: (await card()).id, choice: 1 });
    expect(await call).toEqual({ text: 'Not opened. The user declined.' });
    // Dismissing the card says the same.
    const again = tool.run({ title: 'Yearly price', body: BODY });
    fx.core.inbox.dismiss({ cardId: (await card()).id });
    expect(await again).toEqual({ text: 'Not opened. The user declined.' });
    expect(host.calls.some((c) => c.method === 'createDraftPr')).toBe(false);
  });

  it('answers with the URL when you open it from the dialog instead', async () => {
    const { fx, host, tool, pushed, card } = await setup();
    await pushed();
    const call = tool.run({ title: 'Yearly price', body: BODY });
    const asked = await card();
    await fx.core.prs.open({ spaceId: fx.spaceId, title: 'Yearly price, edited', body: BODY });
    expect((await call).text).toMatch(
      /^Opened the draft PR: https:\/\/fakehost\.invalid\/acme\/web\/pull\/1\./,
    );
    expect(host.prs[0]!.title).toBe('Yearly price, edited');
    expect(fx.core.inbox.get(asked.id).state).toBe('dismissed');
  });

  it('refuses when draft PRs from Strukt are off', async () => {
    const { fx, tool, pushed } = await setup();
    await pushed();
    fx.core.settings.set({ key: 'prs.openDraft', value: false });
    const r = await tool.run({ title: 'Yearly price', body: BODY });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^Draft PRs from Strukt are off for this space/);
  });

  it('waits in the Outbox when offline, then opens the draft from your Send', async () => {
    const net = { up: true };
    const { fx, host, tool, pushed, card } = await setup({ offline: net });
    await pushed();
    net.up = false;
    await fx.core.travel.connectivity.check();
    expect(fx.core.travel.offline()).toBe(true);
    const call = tool.run({ title: 'Yearly price', body: BODY, base: 'main' });
    fx.core.inbox.answer({ cardId: (await card()).id, choice: 0 });
    expect((await call).text).toBe(
      'The user said yes. Strukt is offline, so the draft PR waits in the Outbox and opens when the user sends it.',
    );
    const held = fx.core.outbox.list({ spaceId: fx.spaceId, sent: false });
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ kind: 'open_pr', title: 'Open a draft PR: Yearly price' });
    expect(host.prs).toEqual([]);

    net.up = true;
    await fx.core.travel.connectivity.check();
    await fx.core.travel.connectivity.check();
    await fx.core.outbox.send({ id: held[0]!.id });
    expect(host.prs[0]).toMatchObject({ draft: true, head: 'feat-x', base: 'main', title: 'Yearly price' });
  });
});
