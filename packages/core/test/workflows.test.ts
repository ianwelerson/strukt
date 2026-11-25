import { defaultFakeScript, type FakeScript } from '@strukt/providers/testing';
import { StruktError } from '@strukt/shared';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUILT_IN_WORKFLOWS, parseWorkflow, SHIP_DRAFT_PR_ID } from '../src';
import { makeFixture, waitFor, waitForAsync, type Fixture } from './fixture';

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const error = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof StruktError) return e.message;
    throw e;
  }
  throw new Error('expected an error');
};

/** The fake agent that commits a file when it is told to implement. */
const implementer = (fx: () => Fixture): FakeScript =>
  async function* (turn) {
    if (/plan is approved/i.test(turn.message.text)) {
      await fx().commit('price.ts', 'export const yearly = 990;\n', 'Show the yearly price per month');
    }
    yield* defaultFakeScript(turn);
  };

describe('workflow definitions', () => {
  it('reads the built-in workflows', () => {
    const ship = BUILT_IN_WORKFLOWS.find((w) => w.id === SHIP_DRAFT_PR_ID)!;
    expect(ship.phases.map((p) => [p.name, p.kind, p.requirements])).toEqual([
      ['Scope', 'scope', []],
      ['Build', 'build', []],
      ['Inspect', 'inspect', ['review']],
      ['Open PR', 'open_pr', ['local_checks', 'one_commit', 'explanation']],
      ['Confirm', 'confirm', ['preview', 'visual_match', 'pr_evidence']],
      ['Wrap up', 'wrap_up', ['wrap_up_note']],
    ]);
    expect(BUILT_IN_WORKFLOWS[0]!.phases).toEqual([]);
  });

  it('reads custom phases and says what is wrong with a bad file', () => {
    const w = parseWorkflow(
      'name: Docs\nphases:\n  - name: Write\n    instructions: Use plain words.\n  - name: Review\n    requirements: [review, review]\n',
      'wf_1',
    );
    expect(w.phases).toMatchObject([
      { id: 'write', kind: 'custom', instructions: 'Use plain words.', requirements: [] },
      { id: 'review', kind: 'inspect', requirements: ['review'] },
    ]);
    expect(error(() => parseWorkflow('name: [', 'x'))).toMatch(/isn't valid YAML/);
    expect(error(() => parseWorkflow('phases: []', 'x'))).toMatch(/name/);
    expect(
      error(() => parseWorkflow('name: A\nphases:\n  - name: B\n    requirements: [lint]', 'x')),
    ).toMatch(/Step 1 \(B\): Strukt doesn't know the requirement lint/);
    // Verification's requirements are accepted now that they run (D14).
    expect(
      parseWorkflow(
        'name: A\nphases:\n  - name: B\n    requirements: [preview, visual_match, pr_evidence]',
        'x',
      ).phases[0]!.requirements,
    ).toEqual(['preview', 'visual_match', 'pr_evidence']);
    expect(error(() => parseWorkflow('name: A\nsteps: []', 'x'))).toMatch(/isn't valid/);
  });
});

describe('the workflow engine', () => {
  it('follows Free-form by default and the environment’s workflow when it names one', async () => {
    f = await makeFixture();
    const { core, spaceId } = f;
    expect((await core.workflows.state({ spaceId })).workflow.id).toBe('free-form');
    const docs = core.workflows.save({ yaml: 'name: Docs\nphases:\n  - name: Write\n' });
    expect(core.workflows.list().map((w) => w.name)).toEqual(['Free-form', 'Ship as draft PR', 'Docs']);
    const env = core.environments.list({ projectId: f.projectId })[0]!;
    await core.environments.update({ environmentId: env.id, workflowId: docs.id });
    const other = core.spaces.create({
      projectId: f.projectId,
      environmentId: env.id,
      title: 'Other',
      branch: 'other',
      base: 'main',
    });
    expect((await core.workflows.state({ spaceId: other.id })).workflow.name).toBe('Docs');
    expect(error(() => core.workflows.save({ workflowId: 'free-form', yaml: 'name: X' }))).toMatch(
      /can’t be changed/,
    );
    core.workflows.remove({ workflowId: docs.id });
    expect((await core.workflows.state({ spaceId: other.id })).workflow.id).toBe('free-form');
  });

  it('runs Ship as draft PR from Scope to Inspect: scope card, build, commit', async () => {
    f = await makeFixture({ script: implementer(() => f!) });
    const { core, spaceId } = f;
    await core.workflows.setForSpace({ spaceId, workflowId: SHIP_DRAFT_PR_ID });
    let state = await core.workflows.state({ spaceId });
    expect(state.phases.map((p) => p.status)).toEqual(['hold', 'todo', 'todo', 'todo', 'todo', 'todo']);
    expect(core.spaces.get(spaceId).phase).toBe('Scope');

    await core.ai.runtime.send(spaceId, { text: 'Show the yearly price per month' });
    // The agent's session knows the workflow and its phase.
    expect(f.fake.started[0]!.instructions).toMatch(/Ship as draft PR.*Scope → Build/);
    expect(f.fake.started[0]!.instructions).toMatch(/Current phase: Scope/);
    const card = await waitFor(() =>
      core.inbox.list({ spaceId }).find((c) => c.title === 'Approve the plan?'),
    );
    state = await core.workflows.state({ spaceId });
    expect(state.phases[0]!.status).toBe('hold');
    expect(state.waiting).toBe(true);

    core.inbox.answer({ cardId: card.id, choice: 0 });
    // Implement starts, the agent is told, commits, and the space moves on to Review.
    state = await waitForAsync(async () => {
      const s = await core.workflows.state({ spaceId });
      return s.current === 2 && s;
    });
    expect(state.phases.map((p) => p.status).slice(0, 3)).toEqual(['done', 'done', 'current']);
    expect(state.phases[2]!.requirements[0]).toMatchObject({ requirement: 'review', label: 'Code review' });
    expect(state.git).toMatchObject({ ahead: 1, behind: 0, dirty: 0 });
    const sent = f.fake.sessions
      .values()
      .next()
      .value!.received.map((m) => m.text);
    expect(sent[1]).toMatch(/plan is approved/);
    expect(core.events.list({ types: ['workflow.phase_entered'] }).map((e) => e.data.phase)).toEqual([
      'build',
      'inspect',
    ]);
  });

  it('keeps a plan approval when a check runs before the answer is acted on', async () => {
    f = await makeFixture();
    const { core, spaceId } = f;
    await core.workflows.setForSpace({ spaceId, workflowId: SHIP_DRAFT_PR_ID });
    await core.ai.runtime.send(spaceId, { text: 'Plan it' });
    const card = await waitFor(() =>
      core.inbox.list({ spaceId }).find((c) => c.title === 'Approve the plan?'),
    );
    // The answer is acted on just after it is given. Here it comes while a check is looking at
    // the plan (as it reads whether the agent is busy); the check must not ask again.
    const runtime = core.ai.runtime;
    const isRunning = runtime.isRunning.bind(runtime);
    let answer = true;
    runtime.isRunning = (id) => {
      if (answer) {
        answer = false;
        core.inbox.answer({ cardId: card.id, choice: 0 });
      }
      return isRunning(id);
    };
    try {
      await core.workflows.check({ spaceId });
    } finally {
      runtime.isRunning = isRunning;
    }
    expect(answer).toBe(false);
    await waitForAsync(async () => (await core.workflows.state({ spaceId })).current === 1);
    const open = core.inbox.list({ spaceId }).filter((c) => c.state === 'open');
    expect(open.map((c) => c.title)).not.toContain('Approve the plan?');
    expect(core.events.list({ types: ['workflow.plan_approved'] })).toHaveLength(1);
  });

  it('approves the plan for you when you said Decide for me', async () => {
    f = await makeFixture();
    const { core, spaceId, database } = f;
    database.sqlite.prepare("update spaces set decide_mode = 'auto' where id = ?").run(spaceId);
    await core.workflows.setForSpace({ spaceId, workflowId: SHIP_DRAFT_PR_ID });
    await core.ai.runtime.send(spaceId, { text: 'Plan it' });
    await waitForAsync(async () => (await core.workflows.state({ spaceId })).current === 1);
    expect(core.inbox.list({ spaceId })).toEqual([]);
  });

  it('skips planning and review in Fast mode', async () => {
    f = await makeFixture();
    const { core, spaceId, database } = f;
    database.sqlite.prepare("update spaces set run_mode = 'fast' where id = ?").run(spaceId);
    const state = await core.workflows.setForSpace({ spaceId, workflowId: SHIP_DRAFT_PR_ID });
    expect(state.current).toBe(1);
    expect(state.phases.map((p) => p.status)).toEqual([
      'skipped',
      'current',
      'skipped',
      'todo',
      'todo',
      'todo',
    ]);
    await f.commit('a.ts', 'a\n');
    const after = await core.workflows.check({ spaceId });
    // Review is skipped; the space waits in Draft PR on its requirements.
    expect(after.current).toBe(3);
  });

  it('finishes your own phases when you say so, and never waives a requirement', async () => {
    f = await makeFixture();
    const { core, spaceId } = f;
    const wf = core.workflows.save({
      yaml: 'name: Mine\nphases:\n  - name: Sketch\n  - name: Polish\n    requirements: [one_commit]\n',
    });
    let state = await core.workflows.setForSpace({ spaceId, workflowId: wf.id });
    expect(state).toMatchObject({ current: 0, waiting: true, actions: ['finish_phase'] });
    state = await core.workflows.advance({ spaceId });
    expect(state.current).toBe(1);
    // The one-commit requirement has no check registered here: it stays open.
    await expect(core.workflows.advance({ spaceId })).rejects.toThrow(/isn't finished/);
  });

  it('notices a force-pushed base', async () => {
    f = await makeFixture();
    const { core, spaceId, run, repo, remote } = f;
    await f.commit('mine.ts', 'm\n');
    await core.workflows.check({ spaceId });
    // Someone rewrites main on the remote: the old tip is gone from its history.
    writeFileSync(path.join(repo, 'x.ts'), 'x\n');
    await run(repo, 'add', '.');
    await run(repo, 'commit', '--amend', '-qm', 'rewritten init');
    await run(repo, 'push', '-q', '--force', 'origin', 'main');
    await run(f.worktree, 'fetch', '-q', remote, '+main:refs/remotes/origin/main');
    await core.workflows.check({ spaceId });
    expect(core.events.last(['space.base_force_pushed'])?.subjectId).toBe(spaceId);
  });
});
