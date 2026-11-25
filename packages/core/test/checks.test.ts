import { createLatch } from '@strukt/providers/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SHIP_DRAFT_PR_ID, type ChecksRunner } from '../src';
import { makeFixture, shellRunner, waitFor, waitForAsync, type Fixture } from './fixture';

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

describe('local checks', () => {
  it('runs on the exact commit, records it for the push requirement, and lets the push through', async () => {
    f = await makeFixture();
    const { core, spaceId } = f;
    const sha = await f.commit('a.ts', 'a\n');
    await expect(core.pushes.push({ spaceId })).rejects.toThrow(/haven't run on/);
    const run = await core.checks.run({ spaceId });
    expect(run).toMatchObject({ sha, status: 'queued' });
    await core.checks.idle();
    expect(core.checks.get({ runId: run.id })).toMatchObject({ status: 'passed', flaky: false });
    expect(core.pushes.lastChecks(spaceId)).toMatchObject({
      sha,
      passed: true,
      summary: 'test -f README.md',
    });
    expect((await core.pushes.push({ spaceId })).sha).toBe(sha);
  });

  it('refuses the push after failed checks, and marks a pass on a rerun as flaky', async () => {
    let fail = true;
    const seen: (string | undefined)[] = [];
    const runner: ChecksRunner = async (req) => {
      // The runner gets the space, so its processes carry the space marker for the governor.
      seen.push(req.spaceId);
      const r = await shellRunner(req);
      return fail
        ? { ...r, status: 'failed', commands: r.commands.map((c) => ({ ...c, status: 'failed' as const })) }
        : r;
    };
    f = await makeFixture({ core: () => ({ checksRunner: runner }) });
    const { core, spaceId } = f;
    await f.commit('a.ts', 'a\n');
    await core.checks.run({ spaceId });
    await core.checks.idle();
    await expect(core.pushes.push({ spaceId })).rejects.toThrow(/didn't pass on/);
    fail = false;
    const again = await core.checks.run({ spaceId });
    await core.checks.idle();
    expect(core.checks.get({ runId: again.id })).toMatchObject({ status: 'passed', flaky: true });
    expect(seen).toEqual([spaceId, spaceId]);
  });

  it("gives the runner the space's limits: the app's, then the project's", async () => {
    const seen: { timeoutMs?: number; silenceMs?: number }[] = [];
    const runner: ChecksRunner = async (req) => {
      seen.push({ timeoutMs: req.timeoutMs, silenceMs: req.silenceMs });
      return shellRunner(req);
    };
    f = await makeFixture({ core: () => ({ checksRunner: runner }) });
    const { core, spaceId, projectId } = f;
    await f.commit('a.ts', 'a\n');
    await core.checks.run({ spaceId });
    await core.checks.idle();
    core.settings.set({ key: 'checks.quietMinutes', value: 12 });
    core.settings.set({
      key: 'checks.timeoutMinutes',
      value: 90,
      scope: { scope: 'project', id: projectId },
    });
    await core.checks.run({ spaceId });
    await core.checks.idle();
    expect(seen).toEqual([
      { timeoutMs: 30 * 60_000, silenceMs: 5 * 60_000 },
      { timeoutMs: 90 * 60_000, silenceMs: 12 * 60_000 },
    ]);
  });

  it('runs one at a time per project, and stops a run', async () => {
    const requirement = createLatch();
    let running = 0;
    let most = 0;
    const runner: ChecksRunner = async (req) => {
      running++;
      most = Math.max(most, running);
      await Promise.race([
        requirement.wait,
        new Promise((r) => req.signal?.addEventListener('abort', r, { once: true })),
      ]);
      running--;
      return req.signal?.aborted
        ? { status: 'stopped', commands: [], rewrote: [] }
        : { status: 'passed', commands: [], rewrote: [] };
    };
    f = await makeFixture({ core: () => ({ checksRunner: runner }) });
    const { core, spaceId, run, repo, base } = f;
    await f.commit('a.ts', 'a\n');
    const otherTree = `${base}/spaces/other`;
    await run(repo, 'worktree', 'add', '-q', '-b', 'other', otherTree);
    const other = core.spaces.create({
      projectId: f.projectId,
      title: 'Other',
      branch: 'other',
      base: 'main',
      worktreePath: otherTree,
    });
    const first = await core.checks.run({ spaceId });
    const second = await core.checks.run({ spaceId: other.id });
    // The same commit again joins the run already going.
    expect((await core.checks.run({ spaceId })).id).toBe(first.id);
    await waitFor(() => core.checks.get({ runId: first.id }).status === 'running');
    expect(core.checks.get({ runId: second.id }).status).toBe('queued');
    core.checks.stop({ runId: first.id });
    await waitFor(() => core.checks.get({ runId: second.id }).status === 'running');
    expect(core.checks.get({ runId: first.id }).status).toBe('stopped');
    requirement.open();
    await core.checks.idle();
    expect(most).toBe(1);
  });

  it('tells a waiter when a run ends, without polling: passed, stopped before it started, or broken', async () => {
    const requirement = createLatch();
    let calls = 0;
    const runner: ChecksRunner = async () => {
      calls++;
      if (calls === 2) throw new Error('runner broke');
      await requirement.wait;
      return { status: 'passed', commands: [], rewrote: [] };
    };
    f = await makeFixture({ core: () => ({ checksRunner: runner }) });
    const { core, spaceId, run, repo, base } = f;
    await f.commit('a.ts', 'a\n');
    const otherTree = `${base}/spaces/other`;
    await run(repo, 'worktree', 'add', '-q', '-b', 'other', otherTree);
    const other = core.spaces.create({
      projectId: f.projectId,
      title: 'Other',
      branch: 'other',
      base: 'main',
      worktreePath: otherTree,
    });
    const first = await core.checks.run({ spaceId });
    const queued = await core.checks.run({ spaceId: other.id });
    const reads = vi.spyOn(core.checks, 'get');
    const firstDone = core.checks.finished(first.id);
    const queuedDone = core.checks.finished(queued.id);
    core.checks.stop({ runId: queued.id });
    await expect(queuedDone).resolves.toMatchObject({ status: 'stopped' });
    requirement.open();
    await expect(firstDone).resolves.toMatchObject({ status: 'passed' });
    // Already ended: answers right away.
    await expect(core.checks.finished(first.id)).resolves.toMatchObject({ status: 'passed' });
    expect(reads).not.toHaveBeenCalled();
    // A run whose runner throws still ends, so a waiter never hangs.
    await f.commit('b.ts', 'b\n');
    const broken = await core.checks.run({ spaceId });
    await expect(core.checks.finished(broken.id)).resolves.toMatchObject({ status: 'error' });
  });

  it('starts the checks in Draft PR and sends a failure to the agent', async () => {
    f = await makeFixture();
    const { core, spaceId, database } = f;
    core.projects.update({ projectId: f.projectId, commands: { checks: 'echo nope; exit 1' } });
    database.sqlite.prepare("update spaces set run_mode = 'fast' where id = ?").run(spaceId);
    await core.ai.runtime.send(spaceId, { text: 'hello' });
    await waitFor(() => !core.ai.runtime.isRunning(spaceId));
    await f.commit('a.ts', 'a\n');
    await core.workflows.setForSpace({ spaceId, workflowId: SHIP_DRAFT_PR_ID });
    await core.checks.idle();
    const state = await waitForAsync(async () => {
      const s = await core.workflows.state({ spaceId });
      return s.phases[3]!.requirements[0]!.status === 'failed' && s;
    });
    expect(state.phases[3]!.requirements[0]!.reason).toMatch(/echo nope; exit 1 failed on/);
    await core.workflows.check({ spaceId });
    const received = await waitFor(() => {
      const r = [...f!.fake.sessions.values()].flatMap((s) => s.received.map((m) => m.text));
      return r.find((t) => t.includes('local checks failed'));
    });
    expect(received).toMatch(/nope/);
  });

  it('waits for you when the project has no checks', async () => {
    f = await makeFixture();
    const { core, spaceId, database } = f;
    core.projects.update({ projectId: f.projectId, commands: { checks: '' } });
    database.sqlite.prepare("update spaces set run_mode = 'fast' where id = ?").run(spaceId);
    await f.commit('a.ts', 'a\n');
    const state = await core.workflows.setForSpace({ spaceId, workflowId: SHIP_DRAFT_PR_ID });
    expect(state.phases[3]!.requirements[0]).toMatchObject({ status: 'waiting' });
    await expect(core.checks.run({ spaceId })).rejects.toThrow(/no checks yet/);
  });
});
