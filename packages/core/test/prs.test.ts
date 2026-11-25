import {
  createFakeCodeHost,
  createFakeTracker,
  defaultFakeScript,
  type FakeScript,
} from '@strukt/providers/testing';
import { DEFAULT_PR_DESCRIPTION_PROMPT, StruktError } from '@strukt/shared';
import { clonefile } from '@strukt/native-darwin';
import { realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  hasExplanation,
  NO_CHECKS_NOTE,
  prDescriptionSystem,
  NO_CHECKS_REFUSAL,
  replaceSection,
  SHIP_DRAFT_PR_ID,
} from '../src';
import { makeFixture, waitFor, waitForAsync, type Fixture } from './fixture';

let f: Fixture | undefined;
/**
 * The longest any one step of the whole run may take. The run commits, pushes and runs checks
 * for real; under the full suite's parallel load a step can take several times as long as on
 * its own (about 5 s for the whole run), so each wait allows for that.
 */
const LOADED = 20_000;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

type Host = ReturnType<typeof createFakeCodeHost>;

/** The fake agent: commits when the plan is approved, and reviews with no findings. */
const agent = (fx: () => Fixture): FakeScript =>
  async function* (turn) {
    if (turn.message.text.startsWith('Review ')) {
      yield { type: 'text', text: '{"summary":"Good.","findings":[]}' };
      return;
    }
    if (/plan is approved/i.test(turn.message.text))
      await fx().commit('price.ts', 'export const yearly = 990;\n', 'Show the yearly price per month');
    yield* defaultFakeScript(turn);
  };

const remoteHas = async (fx: Fixture, branch: string) =>
  (
    await fx.run(fx.remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).catch(() => '')
  ).trim();

async function setup(host: Host = createFakeCodeHost(), extra: { tracker?: boolean } = {}) {
  const tracker = createFakeTracker({
    id: 'linear',
    items: [{ key: 'HBR-12', title: 'Yearly price', status: 'st-progress' }],
  });
  f = await makeFixture({
    script: agent(() => f!),
    codeHost: host,
    providers: (r) => {
      if (extra.tracker)
        r.register(
          { kind: 'tracker', id: 'linear', displayName: 'Linear', auth: 'api_key', tested: true },
          tracker,
        );
    },
  });
  return { fx: f, host, tracker };
}

describe('PR descriptions', () => {
  it('writes from your prompt or the built-in one, always asking for the two sections', () => {
    const built = prDescriptionSystem({ 'prs.descriptionPrompt': '', 'prompts.pr': '' });
    expect(built.startsWith(DEFAULT_PR_DESCRIPTION_PROMPT)).toBe(true);
    expect(built).toContain('"## What changed" and "## How to test"');
    const mine = prDescriptionSystem({
      'prs.descriptionPrompt': 'Write for the design team.',
      'prompts.pr': 'Link the design file.',
    });
    expect(mine).not.toContain(DEFAULT_PR_DESCRIPTION_PROMPT);
    expect(mine).toContain('Write for the design team.');
    expect(mine).toContain('Link the design file.');
    expect(mine).toContain('"## What changed" and "## How to test"');
  });

  it('needs a summary and How to test', () => {
    expect(
      hasExplanation('## What changed\nThe price shows per month.\n\n## How to test\n1. Open /pricing'),
    ).toBe(true);
    expect(hasExplanation('## What changed\nThe price.\n')).toBe(false);
    expect(hasExplanation('## How to test\n1. Open it')).toBe(false);
  });

  it('replaces one section and keeps the rest', () => {
    const body = '## What changed\nA.\n\n## Evidence\nold\n\n## Notes\nN.\n';
    expect(replaceSection(body, 'Evidence', 'new')).toBe(
      '## What changed\nA.\n\n## Evidence\nnew\n\n## Notes\nN.\n',
    );
    expect(replaceSection('## What changed\nA.\n', 'Evidence', 'p')).toBe(
      '## What changed\nA.\n\n## Evidence\np\n',
    );
  });
});

describe('Ship as draft PR', () => {
  it(
    'runs Plan to Wrap up: checks, a confirmed draft PR, CI, the wrap-up note',
    async () => {
      const { fx, host, tracker } = await setup(undefined, { tracker: true });
      const { core, spaceId, database } = fx;
      database.sqlite
        .prepare(
          'update spaces set ticket = json(\'{"provider":"manual","id":"HBR-12","key":"HBR-12"}\') where id = ?',
        )
        .run(spaceId);
      await core.workflows.setForSpace({ spaceId, workflowId: SHIP_DRAFT_PR_ID });
      await core.ai.runtime.send(spaceId, { text: 'Show the yearly price per month' });
      const plan = await waitFor(
        () => core.inbox.list({ spaceId }).find((c) => c.title === 'Approve the plan?'),
        LOADED,
      );
      core.inbox.answer({ cardId: plan.id, choice: 0 });

      // Implement → Review → Draft PR: the checks run by themselves, then the PR waits for you.
      const card = await waitForAsync(async () => {
        await core.checks.idle();
        await core.reviews.idle();
        return core.inbox.list({ spaceId }).find((c) => c.title === 'Open a draft PR?');
      }, LOADED);
      let state = await core.workflows.state({ spaceId });
      expect(state.phases[3]!.requirements.map((g) => [g.requirement, g.status])).toEqual([
        ['local_checks', 'passed'],
        ['one_commit', 'passed'],
        ['explanation', 'passed'],
      ]);
      expect(await remoteHas(fx, 'feat-x')).toBe('');
      expect(host.calls.some((c) => c.method === 'createDraftPr')).toBe(false);

      core.inbox.answer({ cardId: card.id, choice: 0 });
      await waitFor(() => host.prs.length === 1, LOADED);
      expect(host.prs[0]).toMatchObject({
        draft: true,
        head: 'feat-x',
        base: 'main',
        title: 'HBR-12: Yearly price',
      });
      expect(hasExplanation(host.prs[0]!.body!)).toBe(true);
      expect(await remoteHas(fx, 'feat-x')).toBe(await fx.head());
      expect(core.spaces.get(spaceId).pr).toMatchObject({ key: '#1' });

      // Verify waits for CI, then Wrap up asks before commenting on the ticket.
      state = await waitForAsync(async () => {
        const s = await core.workflows.check({ spaceId });
        return s.current === 4 && s;
      }, LOADED);
      expect(state.next).toBe('Waiting for CI.');
      host.prs[0]!.checks = { state: 'passing', items: [{ name: 'test', state: 'passing' }] };
      database.sqlite.prepare("update pull_requests set data = json_set(data, '$.polledAt', 0)").run();
      const handoff = await waitForAsync(async () => {
        await core.workflows.check({ spaceId });
        return core.inbox.list({ spaceId }).find((c) => c.title.startsWith('Post the wrap-up note'));
      }, LOADED);
      expect(handoff.body).toMatch(/^Draft PR: https:\/\/fakehost.invalid\/acme\/web\/pull\/1/);
      expect(tracker.calls.filter((c) => c.startsWith('comment'))).toEqual([]);
      core.inbox.answer({ cardId: handoff.id, choice: 0 });
      state = await waitForAsync(async () => {
        const s = await core.workflows.state({ spaceId });
        return s.finished && s;
      }, LOADED);
      expect(tracker.calls).toContain('comment HBR-12');
      expect(core.spaces.get(spaceId).status).toBe('in_review');
      expect(state.next).toMatch(/Marking the PR ready and merging are yours/);
      // Strukt never marks it ready, approves or merges by itself.
      expect(host.calls.map((c) => c.method)).not.toContain('markReady');
      expect(host.prs[0]!.draft).toBe(true);
    },
    4 * LOADED,
  );

  it('refuses to push before the checks pass', async () => {
    const { fx, host } = await setup();
    const { core, spaceId } = fx;
    const checks = 'seq 1 30; echo "sandbox: Operation not permitted" >&2; exit 3';
    core.projects.update({ projectId: fx.projectId, commands: { checks } });
    const sha = await fx.commit('a.ts', 'a\n');
    await expect(core.prs.open({ spaceId, title: 'T', body: 'B', runChecks: false })).rejects.toThrow(
      /haven't run on/,
    );
    // The message says which command failed and shows its last lines.
    const failed = await core.prs.open({ spaceId, title: 'T', body: 'B' }).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(StruktError);
    const message = (failed as StruktError).message;
    expect(message).toMatch(
      new RegExp(
        `^Local checks didn't pass on ${sha.slice(0, 7)}: .* failed with exit code 3\\. Nothing was pushed\\.`,
      ),
    );
    expect(message).toMatch(/\n\nLast lines:\n20\n21\n[\s\S]*30\nsandbox: Operation not permitted$/);
    expect(message).not.toMatch(/^18$/m);
    // A push on its own says the same.
    await expect(core.pushes.push({ spaceId })).rejects.toThrow(/sandbox: Operation not permitted/);
    expect(await remoteHas(fx, 'feat-x')).toBe('');
    expect(host.prs).toEqual([]);
  });

  it('holds on several commits until you squash or approve them', async () => {
    const { fx } = await setup();
    const { core, spaceId, database } = fx;
    database.sqlite.prepare("update spaces set run_mode = 'fast' where id = ?").run(spaceId);
    await fx.commit('a.ts', 'a\n', 'First part');
    await fx.commit('b.ts', 'b\n', 'Second part');
    let state = await core.workflows.setForSpace({ spaceId, workflowId: SHIP_DRAFT_PR_ID });
    expect(state.phases[3]!.requirements[1]).toMatchObject({ status: 'waiting', action: 'approve' });
    expect(await core.prs.squash({ spaceId })).toMatchObject({ commits: 1 });
    state = await core.workflows.check({ spaceId });
    expect(state.phases[3]!.requirements[1]).toMatchObject({ status: 'passed' });
    expect((await fx.run(fx.worktree, 'log', '-1', '--format=%s')).trim()).toBe('First part');
    await fx.commit('c.ts', 'c\n');
    state = await core.workflows.approve({ spaceId, requirement: 'one_commit' });
    expect(state.phases[3]!.requirements[1]).toMatchObject({
      status: 'skipped',
      reason: 'You chose to keep 2 commits.',
    });
    // The approval was for that commit: a new one asks again, and approving again holds.
    await fx.commit('d.ts', 'd\n');
    state = await core.workflows.state({ spaceId });
    expect(state.phases[3]!.requirements[1]).toMatchObject({
      status: 'waiting',
      reason:
        '3 commits, with new ones since you chose to keep them. Squash them into one, or approve again.',
    });
    state = await core.workflows.approve({ spaceId, requirement: 'one_commit' });
    expect(state.phases[3]!.requirements[1]).toMatchObject({
      status: 'skipped',
      reason: 'You chose to keep 3 commits.',
    });
  });

  it('runs the checks on interim commits unless Run CI once is on', async () => {
    const { fx } = await setup();
    const { core, spaceId, database } = fx;
    database.sqlite.prepare("update spaces set run_mode = 'fast' where id = ?").run(spaceId);
    await fx.commit('a.ts', 'a\n', 'First part');
    await fx.commit('b.ts', 'b\n', 'Second part');
    await core.workflows.setForSpace({ spaceId, workflowId: SHIP_DRAFT_PR_ID });
    await core.workflows.check({ spaceId });
    await core.checks.idle();
    // Off (the default): the interim head is checked while one commit still waits.
    expect(core.checks.list({ spaceId }).map((r) => r.sha)).toEqual([await fx.head()]);

    core.settings.set({ key: 'prs.runCiOnce', value: true });
    await fx.commit('c.ts', 'c\n', 'Third part');
    let state = await core.workflows.check({ spaceId });
    await core.checks.idle();
    expect(core.checks.list({ spaceId })).toHaveLength(1);
    expect(state.phases[3]!.requirements[0]).toMatchObject({
      status: 'pending',
      reason: expect.stringMatching(/Run CI once/),
    });
    expect(state.next).toMatch(/^One commit/);

    await core.prs.squash({ spaceId });
    const final = await fx.head();
    await core.workflows.check({ spaceId });
    await core.checks.idle();
    state = await core.workflows.check({ spaceId });
    const runs = core.checks.list({ spaceId });
    expect(runs).toHaveLength(2);
    expect(runs[0]).toMatchObject({ sha: final, status: 'passed' });
    expect(state.phases[3]!.requirements[0]).toMatchObject({ status: 'passed' });
  });

  it('retries a host that is briefly unavailable', async () => {
    const { fx, host } = await setup();
    const { core, spaceId } = fx;
    await fx.commit('a.ts', 'a\n');
    host.failNext('createDraftPr', new StruktError('UNAVAILABLE', 'GitHub answered 502.'), 2);
    await core.prs.open({ spaceId, title: 'T', body: 'B' });
    expect(host.calls.filter((c) => c.method === 'createDraftPr')).toHaveLength(3);
    expect(host.prs).toHaveLength(1);
  });
});

describe('a project with no checks (ADR 0007, 9 November 2026)', () => {
  const READY = (branch: string) => `Ready to push ${branch}`;

  it('refuses a push or a PR for the agent and automatic steps, and hands it to you', async () => {
    const { fx, host } = await setup();
    const { core, spaceId } = fx;
    core.projects.update({ projectId: fx.projectId, commands: { checks: '' } });
    await fx.commit('a.ts', 'a\n');

    // Strukt's own push (an agent's request or a workflow step) is refused with the reason.
    const refused = await core.pushes.push({ spaceId }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(StruktError);
    expect((refused as StruktError).message).toBe(NO_CHECKS_REFUSAL);
    expect((refused as StruktError).details).toEqual({ reason: 'no_checks' });
    expect(await remoteHas(fx, 'feat-x')).toBe('');

    // An agent's tool hears the same, and the space gets a Ready to push card.
    expect(core.prs.agentRefusal(spaceId)).toBe(NO_CHECKS_REFUSAL);
    const card = await waitFor(() => core.inbox.list({ spaceId }).find((c) => c.title === READY('feat-x')));
    expect(card).toMatchObject({ kind: 'todo', options: [] });
    expect(card.body).toMatch(
      /^No checks set for this project\. Push and open the PR yourself when it's ready\./,
    );
    // Once per commit: asking again doesn't stack cards.
    core.prs.agentRefusal(spaceId);
    await new Promise((r) => setTimeout(r, 20));
    expect(core.inbox.list({ spaceId }).filter((c) => c.title === READY('feat-x'))).toHaveLength(1);
    expect(host.calls.some((c) => c.method === 'createDraftPr')).toBe(false);
  });

  it('lets you push and open the PR yourself, without checks', async () => {
    const { fx, host } = await setup();
    const { core, spaceId } = fx;
    core.projects.update({ projectId: fx.projectId, commands: { checks: '' } });
    const sha = await fx.commit('a.ts', 'a\n');

    expect(await core.prs.view({ spaceId })).toMatchObject({ pr: null, noChecks: true });
    // Your push (the window's Push dialog or the CLI, both after a confirm).
    expect(await core.pushes.pushOrHold({ spaceId })).toMatchObject({ sha, branch: 'feat-x' });
    expect(await remoteHas(fx, 'feat-x')).toBe(sha);
    expect(core.checks.list({ spaceId })).toEqual([]);

    // Your PR, from the Open a draft PR dialog: no checks to wait for.
    await core.prs.open({ spaceId, title: 'T', body: 'B' });
    expect(host.prs).toHaveLength(1);
    expect(host.prs[0]).toMatchObject({ draft: true, head: 'feat-x' });
    const pushed = fx.database.events.list({
      types: ['space.pushed'],
      subjectType: 'space',
      subjectId: spaceId,
    });
    expect(pushed.at(-1)?.data).toMatchObject({ sha, withoutChecks: true });

    // Newer commits go up only when you update the PR.
    const next = await fx.commit('b.ts', 'b\n');
    await core.prs.update({ spaceId });
    expect(await remoteHas(fx, 'feat-x')).toBe(next);
  });

  it('stops the Draft PR phase at a Ready to push card instead of opening the PR', async () => {
    const { fx, host } = await setup();
    const { core, spaceId, database } = fx;
    core.projects.update({ projectId: fx.projectId, commands: { checks: '' } });
    database.sqlite.prepare("update spaces set run_mode = 'fast' where id = ?").run(spaceId);
    await fx.commit('price.ts', 'export const yearly = 990;\n', 'Show the yearly price per month');
    await core.workflows.setForSpace({ spaceId, workflowId: SHIP_DRAFT_PR_ID });
    expect(core.workflows.instructionsFor(core.spaces.get(spaceId))).toMatch(
      /This project has no checks, so Strukt never pushes it or opens its pull request for you\./,
    );

    const card = await waitForAsync(async () => {
      await core.reviews.idle();
      await core.workflows.check({ spaceId });
      return core.inbox.list({ spaceId }).find((c) => c.title === READY('feat-x'));
    }, LOADED);
    let state = await core.workflows.state({ spaceId });
    expect(state.phases[3]!.requirements[0]).toMatchObject({
      requirement: 'local_checks',
      status: 'waiting',
      reason: NO_CHECKS_NOTE,
    });
    expect(state.next).toBe(NO_CHECKS_NOTE);
    expect(state.waiting).toBe(true);
    // No Open a draft PR card, no push, no PR.
    expect(core.inbox.list({ spaceId }).some((c) => c.title === 'Open a draft PR?')).toBe(false);
    expect(await remoteHas(fx, 'feat-x')).toBe('');
    expect(host.calls.some((c) => c.method === 'createDraftPr')).toBe(false);

    // You open it: the card closes and the phase moves on, the requirement standing aside with why.
    await core.prs.open({
      spaceId,
      title: 'T',
      body: '## What changed\nThe price.\n\n## How to test\n1. Open it',
    });
    expect(core.inbox.get(card.id).state).not.toBe('open');
    state = await waitForAsync(async () => {
      const s = await core.workflows.check({ spaceId });
      return s.current === 4 && s;
    }, LOADED);
    expect(state.phases[3]!.requirements[0]).toMatchObject({
      status: 'skipped',
      reason: 'No checks set for this project. You pushed and opened the PR yourself.',
    });
  });

  it('keeps the requirement for a project with checks: nothing is refused to ask for', async () => {
    const { fx } = await setup();
    const { core, spaceId } = fx;
    await fx.commit('a.ts', 'a\n');
    expect(core.prs.agentRefusal(spaceId)).toBeNull();
    expect((await core.prs.view({ spaceId })).noChecks).toBe(false);
    // Your push still waits for the checks on the exact commit.
    await expect(core.pushes.pushOrHold({ spaceId })).rejects.toThrow(/haven't run on/);
    const state = await core.workflows.setForSpace({ spaceId, workflowId: SHIP_DRAFT_PR_ID });
    expect(state.phases[3]!.requirements[0]!.reason).not.toBe(NO_CHECKS_NOTE);
  });
});

async function withOpenPr(host: Host = createFakeCodeHost()) {
  const s = await setup(host);
  await s.fx.commit('a.ts', 'a\n');
  await s.fx.core.ai.runtime.send(s.fx.spaceId, { text: 'hello' });
  await waitFor(() => !s.fx.core.ai.runtime.isRunning(s.fx.spaceId));
  await s.fx.core.prs.open({
    spaceId: s.fx.spaceId,
    title: 'T',
    body: '## What changed\nStuff here.\n\n## How to test\n1. Run it',
  });
  return s;
}

const sentTexts = (fx: Fixture) =>
  [...fx.fake.sessions.values()].flatMap((s) => s.received.map((m) => m.text));

describe('CI waits and watching', () => {
  it('records CI runs for Activity › Runs as checks start and end, once each', async () => {
    const { fx, host } = await withOpenPr();
    const { core, spaceId } = fx;
    host.prs[0]!.checks = {
      state: 'pending',
      items: [
        { name: 'test', state: 'pending' },
        { name: 'lint', state: 'passing' },
      ],
    };
    await core.prs.refresh({ spaceId });
    host.prs[0]!.checks = {
      state: 'failing',
      items: [
        { name: 'test', state: 'failing' },
        { name: 'lint', state: 'passing' },
      ],
    };
    await core.prs.refresh({ spaceId });
    await core.prs.refresh({ spaceId });
    const ci = core.runs.list({ spaceId }).filter((r) => r.kind === 'ci');
    expect(ci.map((r) => [r.summary, r.outcome]).sort()).toEqual([
      ['lint', 'passed'],
      ['test', 'failed'],
    ]);
    // A rerun of the same check on the same head is a new run.
    host.prs[0]!.checks = { state: 'pending', items: [{ name: 'test', state: 'pending' }] };
    await core.prs.refresh({ spaceId });
    expect(
      core.runs.list({ spaceId }).filter((r) => r.kind === 'ci' && r.outcome === 'running'),
    ).toHaveLength(1);
  });

  it('reruns infrastructure failures once, notices a used-up budget once, and sends real failures', async () => {
    const { fx, host } = await withOpenPr();
    const { core, spaceId } = fx;
    host.prs[0]!.checks = {
      state: 'failing',
      items: [{ name: 'build', state: 'failing', failure: 'infra', id: '7' }],
    };
    await core.prs.refresh({ spaceId });
    await core.prs.refresh({ spaceId });
    expect(host.calls.filter((c) => c.method === 'rerunChecks')).toHaveLength(1);
    host.prs[0]!.checks = {
      state: 'failing',
      items: [{ name: 'build', state: 'failing', failure: 'budget' }],
    };
    await core.prs.refresh({ spaceId });
    await core.prs.refresh({ spaceId });
    expect(core.inbox.list({ spaceId }).filter((c) => c.title.startsWith("CI didn't run"))).toHaveLength(1);
    expect(host.calls.filter((c) => c.method === 'rerunChecks')).toHaveLength(2);
    expect((await core.prs.view({ spaceId })).issues.map((i) => i.kind)).toEqual(['budget']);

    host.prs[0]!.checks = {
      state: 'failing',
      items: [{ name: 'lint', state: 'failing', url: 'https://ci.invalid/1' }],
    };
    await core.prs.refresh({ spaceId });
    const card = core.inbox.list({ spaceId }).find((c) => c.title === '#1 CI failed: lint.')!;
    core.inbox.answer({ cardId: card.id, choice: 0 });
    const text = await waitFor(() => sentTexts(fx).find((t) => t.includes('CI failed: lint')));
    expect(text).toContain('https://ci.invalid/1');
  });

  it('sends conflicts straight to the space, and shows changes requested until review is re-requested', async () => {
    const { fx, host } = await withOpenPr();
    const { core, spaceId } = fx;
    host.prs[0]!.mergeable = false;
    await core.prs.refresh({ spaceId });
    await waitFor(() => sentTexts(fx).find((t) => t.includes('merge conflicts')));
    expect(core.inbox.list({ spaceId }).some((c) => c.title.includes('merge conflicts'))).toBe(false);

    host.prs[0]!.mergeable = true;
    host.prs[0]!.review = 'changes_requested';
    host.prs[0]!.reviewers = [{ login: 'lena-m', state: 'changes_requested' }];
    host.prs[0]!.checks = { state: 'pending', items: [] };
    host.prs[0]!.comments.push(
      {
        id: 'c1',
        author: 'lena-m',
        bot: false,
        body: 'Debounce this.',
        path: 'a.ts',
        line: 1,
        createdAt: new Date(),
      },
      { id: 'c2', author: 'ci[bot]', bot: true, body: 'Preview ready.', createdAt: new Date() },
      { id: 'c3', author: 'you', bot: false, body: 'Will do.', createdAt: new Date() },
    );
    let view = await core.prs.refresh({ spaceId });
    expect(view.next).toMatch(/Answer the requested changes/);
    expect(view.issues.map((i) => i.kind)).toEqual(['changes_requested', 'comments']);
    expect(view.issues[1]!.text).toBe('1 new comment from lena-m.');
    // Only what blocks the merge, by default.
    expect(core.inbox.list({ spaceId }).map((c) => c.title)).toEqual(['#1 lena-m asked for changes.']);
    await expect(core.prs.rerequestReview({ spaceId })).rejects.toThrow(/once the checks are green/);
    host.prs[0]!.checks = { state: 'passing', items: [] };
    view = await core.prs.refresh({ spaceId });
    expect(view.actions).toContain('rerequest_review');
    await core.prs.rerequestReview({ spaceId });
    expect(host.calls.find((c) => c.method === 'requestReview')?.args).toEqual([1, ['lena-m']]);
    expect(core.inbox.list({ spaceId })).toEqual([]);
  });

  it('calls checks green only when CI passed, not when the PR has none', async () => {
    const { fx, host } = await withOpenPr();
    const { core, spaceId } = fx;
    host.prs[0]!.checks = { state: 'none', items: [] };
    expect((await core.prs.refresh({ spaceId })).next).toBe(
      'No CI checks on it. Mark it ready when you are happy.',
    );
    host.prs[0]!.checks = { state: 'passing', items: [{ name: 'test', state: 'passing' }] };
    expect((await core.prs.refresh({ spaceId })).next).toBe(
      'Checks are green. Mark it ready when you are happy.',
    );
  });

  it('closes the watch when the PR merges and marks the space done', async () => {
    const { fx, host } = await withOpenPr();
    const { core, spaceId } = fx;
    host.prs[0]!.mergeable = false;
    core.settings.set({ key: 'prs.fixConflicts', value: false });
    await core.prs.refresh({ spaceId });
    expect(core.inbox.list({ spaceId })).toHaveLength(1);
    host.prs[0]!.state = 'merged';
    await core.prs.watchAll();
    expect(core.inbox.list({ spaceId })).toEqual([]);
    expect(core.spaces.get(spaceId).status).toBe('done');
    expect((await core.prs.view({ spaceId })).next).toBe('Merged. More to do? Start a new PR.');
  });

  it('updates a branch that fell behind: rebase, checks, a safe force-push', async () => {
    const { fx, host } = await withOpenPr();
    const { core, spaceId, run, repo } = fx;
    const before = await fx.head();
    writeFileSync(path.join(repo, 'base.ts'), 'b\n');
    await run(repo, 'add', '.');
    await run(repo, 'commit', '-qm', 'base moves');
    await run(repo, 'push', '-q', 'origin', 'main');
    host.prs[0]!.behindBy = 1;
    const view = await core.prs.refresh({ spaceId });
    expect(view.actions).toContain('update_branch');
    // Behind isn't a blocker: no card by default.
    expect(core.inbox.list({ spaceId })).toEqual([]);
    await core.prs.updateBranch({ spaceId });
    const after = await fx.head();
    expect(after).not.toBe(before);
    expect(await remoteHas(fx, 'feat-x')).toBe(after);
    expect(core.pushes.lastChecks(spaceId)?.sha).toBe(after);
  });

  it("keeps the PR's draft flag, review decision and checks for the shell, and says when they change", async () => {
    const { fx, host } = await withOpenPr();
    const { core, spaceId, database } = fx;
    const space = () => core.spaces.get(spaceId);
    const changes = () =>
      database.events.list({ subjectId: spaceId, types: ['pr.status_changed'] }).map((e) => e.data);
    expect(core.prs.summaryOf(space())).toMatchObject({
      number: 1,
      url: 'https://fakehost.invalid/acme/web/pull/1',
      state: 'open',
      draft: true,
      review: 'none',
    });

    host.prs[0]!.checks = { state: 'passing', items: [{ name: 'test', state: 'passing' }] };
    host.prs[0]!.review = 'changes_requested';
    await core.prs.refresh({ spaceId });
    expect(core.prs.summaryOf(space())).toMatchObject({
      draft: true,
      review: 'changes_requested',
      checks: 'passing',
    });
    // Nothing new: no event.
    await core.prs.refresh({ spaceId });
    expect(changes()).toHaveLength(1);

    await core.prs.markReady({ spaceId });
    expect(core.prs.summaryOf(space())).toMatchObject({ draft: false });
    expect(database.events.list({ subjectId: spaceId, types: ['pr.marked_ready'] })).toHaveLength(1);

    host.prs[0]!.review = 'approved';
    await core.prs.refresh({ spaceId });
    expect(core.prs.summaryOf(space())).toMatchObject({ state: 'open', draft: false, review: 'approved' });
    expect(changes().at(-1)).toMatchObject({
      number: 1,
      draft: false,
      review: 'approved',
      checks: 'passing',
    });

    host.prs[0]!.state = 'closed';
    await core.prs.refresh({ spaceId });
    expect(core.prs.summaryOf(space())).toMatchObject({ state: 'closed' });
    expect(changes().at(-1)).toMatchObject({ state: 'closed' });
  });

  it('has no PR summary before a PR, nor for an earlier iteration', async () => {
    const { fx, host } = await withOpenPr();
    const { core, spaceId } = fx;
    host.prs[0]!.state = 'merged';
    await core.prs.refresh({ spaceId });
    expect(core.prs.summaryOf(core.spaces.get(spaceId))).toMatchObject({ state: 'merged' });
    expect(core.prs.summaryOf({ ...core.spaces.get(spaceId), iteration: 2 })).toBeNull();
    expect(core.prs.summaryOf({ id: 'spc_none', iteration: 1 })).toBeNull();
  });

  it('marks ready only when you ask', async () => {
    const { fx, host } = await withOpenPr();
    await fx.core.prs.markReady({ spaceId: fx.spaceId });
    expect(host.prs[0]!.draft).toBe(false);
  });
});

describe('a new iteration after the PR', () => {
  /** Squash-merges the space's PR into main, as the code host's merge button does. */
  async function merge(fx: Fixture, host: Host) {
    writeFileSync(path.join(fx.repo, 'a.ts'), 'a\n');
    await fx.run(fx.repo, 'add', '.');
    await fx.run(fx.repo, 'commit', '-qm', 'T (#1)');
    await fx.run(fx.repo, 'push', '-q', 'origin', 'main');
    host.prs[0]!.state = 'merged';
    await fx.core.prs.watchAll();
    expect(fx.core.spaces.get(fx.spaceId).status).toBe('done');
  }

  it(
    'moves a merged space to a new branch from its base, so the next PR holds only the new work',
    async () => {
      const { fx, host } = await withOpenPr();
      const { core, spaceId, run, worktree } = fx;
      await core.workflows.setForSpace({ spaceId, workflowId: SHIP_DRAFT_PR_ID });
      await merge(fx, host);
      // A fix made after the merge comes along. The merged commits don't.
      await fx.commit('b.ts', 'b\n', 'Fix what QA found');

      const space = await core.prs.newIteration(spaceId);
      // Back to building.
      expect(core.workflows.data(spaceId).phase).toBe(1);
      expect(space).toMatchObject({ iteration: 2, branch: 'feat-x-2', status: 'ready', pr: null });
      expect((await run(worktree, 'symbolic-ref', '--short', 'HEAD')).trim()).toBe('feat-x-2');
      expect((await run(worktree, 'log', '--format=%s', 'origin/main..HEAD')).trim()).toBe(
        'Fix what QA found',
      );
      // No upstream, so a bare git push never lands on main.
      expect(await run(worktree, 'config', '--get', 'branch.feat-x-2.merge').catch(() => '')).toBe('');
      // The merged branch stays as it was.
      expect(await remoteHas(fx, 'feat-x')).not.toBe('');
      // The merged PR isn't this iteration's.
      const view = await core.prs.view({ spaceId });
      expect(view).toMatchObject({ pr: null, actions: ['open'] });

      await core.prs.open({ spaceId, title: 'T again', body: 'B' });
      expect(host.prs[1]).toMatchObject({ head: 'feat-x-2', base: 'main' });
      expect(core.spaces.get(spaceId).pr).toMatchObject({ key: '#2' });
      expect(core.prs.history({ spaceId }).map((p) => [p.number, p.state, p.iteration, p.head])).toEqual([
        [2, 'open', 2, 'feat-x-2'],
        [1, 'merged', 1, 'feat-x'],
      ]);
      const started = fx.database.events.list({ types: ['space.iteration_started'] }).at(-1);
      expect(started?.data).toMatchObject({
        iteration: 2,
        after: 1,
        afterState: 'merged',
        branch: 'feat-x-2',
      });
    },
    3 * LOADED,
  );

  it('names the third round from the stem, and skips names in use', async () => {
    const { fx, host } = await withOpenPr();
    const { core, spaceId, run, worktree } = fx;
    await merge(fx, host);
    await run(worktree, 'branch', 'feat-x-2', 'main');
    expect((await core.prs.newIteration(spaceId)).branch).toBe('feat-x-3');
    fx.database.sqlite.prepare("update pull_requests set state = 'merged'").run();
    await fx.commit('c.ts', 'c\n');
    await core.prs.open({ spaceId, title: 'T', body: 'B' }).catch(() => {});
    fx.database.sqlite.prepare("update pull_requests set state = 'merged'").run();
    expect((await core.prs.newIteration(spaceId)).branch).toBe('feat-x-4');
  });

  it('keeps an open PR: the new iteration goes on it, on the same branch', async () => {
    const { fx } = await withOpenPr();
    const { core, spaceId } = fx;
    const space = await core.prs.newIteration(spaceId);
    expect(space).toMatchObject({ iteration: 2, branch: 'feat-x', pr: { key: '#1' } });
    expect((await core.prs.view({ spaceId })).pr?.number).toBe(1);
  });

  it('asks you to commit first, and changes nothing', async () => {
    const { fx, host } = await withOpenPr();
    const { core, spaceId, worktree } = fx;
    await merge(fx, host);
    writeFileSync(path.join(worktree, 'a.ts'), 'changed\n');
    await expect(core.prs.newIteration(spaceId)).rejects.toThrow(/Commit or discard the uncommitted changes/);
    expect(core.spaces.get(spaceId)).toMatchObject({ iteration: 1, branch: 'feat-x', status: 'done' });
  });
});

describe('stacked PRs', () => {
  it('moves a stacked PR onto the base when the one under it merges', async () => {
    const { fx, host } = await withOpenPr();
    const { core, spaceId, run, repo, base } = fx;
    const childTree = `${base}/spaces/child`;
    await run(repo, 'worktree', 'add', '-q', '-b', 'child', childTree, 'feat-x');
    writeFileSync(path.join(childTree, 'c.ts'), 'c\n');
    await run(childTree, 'add', '.');
    await run(childTree, 'commit', '-qm', 'child work');
    const child = core.spaces.create({
      projectId: fx.projectId,
      title: 'Child',
      branch: 'child',
      base: 'feat-x',
      worktreePath: childTree,
    });
    fx.database.sqlite
      .prepare('update spaces set stacked_on = ?, status = ? where id = ?')
      .run(spaceId, 'ready', child.id);
    await core.prs.open({ spaceId: child.id, title: 'Child', body: 'B' });
    expect(host.prs[1]!.base).toBe('feat-x');

    // The parent is squash-merged into main.
    writeFileSync(path.join(repo, 'a.ts'), 'a\n');
    await run(repo, 'add', '.');
    await run(repo, 'commit', '-qm', 'parent (squashed)');
    await run(repo, 'push', '-q', 'origin', 'main');
    host.prs[0]!.state = 'merged';
    await core.prs.refresh({ spaceId });
    const card = await waitFor(() =>
      core.inbox.list({ spaceId: child.id }).find((c) => c.title.includes('was merged')),
    );
    core.inbox.answer({ cardId: card.id, choice: 0 });
    await waitFor(() => host.prs[1]!.base === 'main');
    expect(core.spaces.get(child.id)).toMatchObject({ base: 'main', stackedOn: null });
    const log = (await run(childTree, 'log', '--format=%s', 'origin/main..HEAD')).trim();
    expect(log).toBe('child work');
  });
});

describe.runIf(process.platform === 'darwin')('a space opened from an existing branch', () => {
  async function opened() {
    const host = createFakeCodeHost();
    const root = path.join(realpathSync(tmpdir()), `strukt-from-${process.pid}-${Date.now()}`);
    f = await makeFixture({
      codeHost: host,
      core: () => ({
        spaces: { root, clone: clonefile, runCommand: async () => {}, firstPrompt: async () => undefined },
      }),
    });
    const fx = f;
    const close = fx.close;
    fx.close = async () => {
      await close();
      rmSync(root, { recursive: true, force: true });
    };
    // Develop is the environment work goes into. Their work and an idle branch start from it.
    await fx.run(fx.repo, 'branch', 'develop', 'main');
    await fx.run(fx.repo, 'push', '-q', 'origin', 'develop');
    await fx.run(fx.repo, 'branch', 'their-work', 'develop');
    await fx.run(fx.repo, 'branch', 'idle', 'develop');
    const env = await fx.core.environments.add({
      projectId: fx.projectId,
      name: 'Develop',
      baseBranch: 'develop',
    });
    return { fx, host, env };
  }

  it(
    "opens its PR against the environment's base, and says why when there is nothing to open",
    async () => {
      const { fx, host, env } = await opened();
      const { core, projectId } = fx;
      const space = await core.spaces.start({
        projectId,
        environmentId: env.id,
        title: 'Their work',
        fromBranch: 'their-work',
        start: 'blank',
      });
      expect(space.base).toBe('develop');
      const ready = await core.spaces.settled(space.id);
      expect(ready.status).toBe('ready');
      writeFileSync(path.join(ready.worktreePath!, 'b.ts'), 'b\n');
      await fx.run(ready.worktreePath!, 'add', 'b.ts');
      await fx.run(ready.worktreePath!, 'commit', '-qm', 'Their change');
      await core.prs.open({ spaceId: space.id, title: 'Their work', body: 'B' });
      expect(host.prs[0]).toMatchObject({ base: 'develop' });

      const idle = await core.spaces.start({
        projectId,
        environmentId: env.id,
        title: 'Idle',
        fromBranch: 'idle',
        start: 'blank',
      });
      await core.spaces.settled(idle.id);
      await expect(core.prs.open({ spaceId: idle.id, title: 'Idle', body: 'B' })).rejects.toThrow(
        "idle has no commits that aren't in develop. Commit your change in the space, then open the PR.",
      );
    },
    2 * LOADED,
  );

  it("fixes older bases: its own branch gets the environment's base, origin/ goes", async () => {
    const { fx, env } = await opened();
    const space = await fx.core.spaces.start({
      projectId: fx.projectId,
      environmentId: env.id,
      title: 'Old',
      fromBranch: 'idle',
      start: 'blank',
    });
    await fx.core.spaces.settled(space.id);
    fx.database.sqlite.prepare('update spaces set base = branch where id = ?').run(space.id);
    expect(fx.core.fixSpaceBases()).toEqual([space.id]);
    expect(fx.core.spaces.get(space.id).base).toBe('develop');
    fx.database.sqlite.prepare("update spaces set base = 'origin/develop' where id = ?").run(space.id);
    expect(fx.core.fixSpaceBases()).toEqual([space.id]);
    expect(fx.core.spaces.get(space.id).base).toBe('develop');
    expect(fx.core.fixSpaceBases()).toEqual([]);
  });
});
