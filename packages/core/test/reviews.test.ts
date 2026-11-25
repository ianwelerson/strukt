import { defaultFakeScript, type FakeScript } from '@strukt/providers/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_REVIEW_PROMPT } from '@strukt/shared';
import { decideReview, requirementInstructions, parseReviewAnswer, SHIP_DRAFT_PR_ID } from '../src';
import { makeFixture, waitForAsync, type Fixture } from './fixture';

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const file = (path: string, hash: string, lines = 10) => ({ path, hash, lines });

describe('reviews that don’t repeat', () => {
  const none = new Set<string>();
  it('holds when the same changes come back after a rebase', () => {
    const files = [file('a.ts', 'h1'), file('b.ts', 'h2')];
    expect(
      decideReview({
        reviewed: files,
        current: [...files],
        baseChanged: none,
        findingFiles: none,
        changedLines: {},
      }).kind,
    ).toBe('holds');
  });

  it('checks only conflict files, the review’s own fixes, or tests and docs', () => {
    const reviewed = [file('a.ts', 'h1'), file('b.ts', 'h2')];
    const changedA = [file('a.ts', 'h9'), file('b.ts', 'h2')];
    expect(
      decideReview({
        reviewed,
        current: changedA,
        baseChanged: new Set(['a.ts']),
        findingFiles: none,
        changedLines: { 'a.ts': 300 },
      }),
    ).toMatchObject({ kind: 'focused', files: ['a.ts'], reason: expect.stringMatching(/base also changed/) });
    expect(
      decideReview({
        reviewed,
        current: changedA,
        baseChanged: none,
        findingFiles: new Set(['a.ts']),
        changedLines: { 'a.ts': 60 },
      }),
    ).toMatchObject({ kind: 'focused', reason: expect.stringMatching(/own fixes/) });
    expect(
      decideReview({
        reviewed,
        current: changedA,
        baseChanged: none,
        findingFiles: new Set(['a.ts']),
        changedLines: { 'a.ts': 61 },
      }).kind,
    ).toBe('full');
    const tests = [...reviewed, file('a.test.ts', 'h3'), file('docs/x.md', 'h4')];
    expect(
      decideReview({
        reviewed,
        current: tests,
        baseChanged: none,
        findingFiles: none,
        changedLines: { 'a.test.ts': 200, 'docs/x.md': 200 },
      }),
    ).toMatchObject({ kind: 'focused', files: ['a.test.ts', 'docs/x.md'] });
    expect(
      decideReview({
        reviewed,
        current: tests,
        baseChanged: none,
        findingFiles: none,
        changedLines: { 'a.test.ts': 201, 'docs/x.md': 200 },
      }).kind,
    ).toBe('full');
    expect(
      decideReview({
        reviewed: null,
        current: reviewed,
        baseChanged: none,
        findingFiles: none,
        changedLines: {},
      }).kind,
    ).toBe('full');
  });

  it('reads the review’s JSON even with text around it', () => {
    expect(
      parseReviewAnswer(
        'Here:\n{"summary":"ok","findings":[{"title":"t","file":"a.ts","line":3,"severity":"high","detail":"d"}]}',
      ),
    ).toEqual({
      summary: 'ok',
      findings: [{ title: 't', file: 'a.ts', line: 3, severity: 'high', detail: 'd' }],
    });
    expect(() => parseReviewAnswer('no json')).toThrow();
  });
});

/** The fake agent reviews: one finding on the first review, none after. */
function reviewer(): { script: FakeScript; prompts: string[]; readOnly: boolean[] } {
  const prompts: string[] = [];
  const readOnly: boolean[] = [];
  const script: FakeScript = async function* (turn) {
    if (turn.message.text.startsWith('Review ')) {
      prompts.push(turn.message.text);
      readOnly.push(turn.session.readOnly);
      const findings =
        prompts.length === 1
          ? [
              {
                title: 'Rounding on odd prices',
                file: 'price.ts',
                line: 1,
                severity: 'med',
                detail: 'Round to cents.',
              },
            ]
          : [];
      yield { type: 'text', text: JSON.stringify({ summary: 'Reads well.', findings }) };
      return;
    }
    yield* defaultFakeScript(turn);
  };
  return { script, prompts, readOnly };
}

describe('the review requirement', () => {
  it('reviews after the commit, waits on findings, and passes once they are fixed', async () => {
    const r = reviewer();
    f = await makeFixture({ script: r.script });
    const { core, spaceId } = f;
    await f.commit('price.ts', 'export const yearly = 990 / 12;\n');
    const wf = core.workflows.save({
      yaml: 'name: R\nphases:\n  - name: Review\n    requirements: [review]\n',
    });
    await core.workflows.setForSpace({ spaceId, workflowId: wf.id });
    await core.reviews.idle();
    const state = await core.workflows.state({ spaceId });
    expect(state.phases[0]!.requirements[0]).toMatchObject({
      status: 'waiting',
      reason: expect.stringMatching(/1 open finding/),
    });
    expect(state.phases[0]!.status).toBe('hold');
    expect(r.readOnly).toEqual([true]);
    expect(r.prompts[0]).toContain('+export const yearly');
    const review = core.reviews.latest(spaceId)!;
    expect(review.findings).toMatchObject([{ id: 'F1', title: 'Rounding on odd prices', state: 'open' }]);

    // The fix touches only the finding's file and a few lines: a focused check.
    await f.commit('price.ts', 'export const yearly = Math.round(99000 / 12) / 100;\n');
    expect(await core.reviews.plan({ spaceId })).toMatchObject({ kind: 'focused', files: ['price.ts'] });
    await core.workflows.check({ spaceId });
    await core.reviews.idle();
    expect(core.reviews.latest(spaceId)).toMatchObject({ kind: 'focused', findings: [] });
    await waitForAsync(async () => {
      const s = await core.workflows.state({ spaceId });
      return s.finished && s;
    });
    expect(r.prompts).toHaveLength(2);
  });

  it('uses your review prompt from Settings, keeping the read-only rules and the answer format', async () => {
    const r = reviewer();
    f = await makeFixture({ script: r.script });
    const { core, spaceId } = f;
    core.settings.set({ key: 'review.prompt', value: 'Focus on **accessibility** only.' });
    await f.commit('price.ts', 'export const yearly = 1;\n');
    await core.reviews.run({ spaceId });
    await core.reviews.idle();
    const session = [...f.fake.sessions.values()].find((s) => s.readOnly)!;
    const said = session.options.instructions ?? '';
    expect(said).toContain('Focus on **accessibility** only.');
    expect(said).not.toContain(DEFAULT_REVIEW_PROMPT);
    expect(said).toContain('Never change a file');
    expect(said).toContain('Answer with one JSON object');
    // Empty is the built-in prompt.
    expect(requirementInstructions('  ')).toContain(DEFAULT_REVIEW_PROMPT);
  });

  it('holds after a rebase with the same changes, and passes when findings are dismissed', async () => {
    const r = reviewer();
    f = await makeFixture({ script: r.script });
    const { core, spaceId, run, repo, worktree } = f;
    await f.commit('price.ts', 'export const yearly = 1;\n');
    await core.reviews.run({ spaceId });
    await core.reviews.idle();
    const first = core.reviews.latest(spaceId)!;
    core.reviews.dismiss({ reviewId: first.id, findingId: 'F1' });
    // The base moves; the branch is rebased with the same change.
    await run(repo, 'commit', '--allow-empty', '-qm', 'base moves');
    await run(worktree, 'rebase', '-q', 'main');
    const wf = core.workflows.save({
      yaml: 'name: R\nphases:\n  - name: Review\n    requirements: [review]\n',
    });
    const state = await core.workflows.setForSpace({ spaceId, workflowId: wf.id });
    expect(state.finished).toBe(true);
    expect(r.prompts).toHaveLength(1);
    expect(await core.reviews.plan({ spaceId })).toMatchObject({ kind: 'holds' });
  });

  it('sends findings to the agent when you ask, and is skipped when turned off', async () => {
    const r = reviewer();
    f = await makeFixture({ script: r.script });
    const { core, spaceId } = f;
    await f.commit('price.ts', 'x\n');
    await core.reviews.run({ spaceId });
    await core.reviews.idle();
    expect(await core.reviews.send({ spaceId })).toEqual({ sent: 1 });
    const text = await waitForAsync(
      async () => [...f!.fake.sessions.values()].find((s) => !s.readOnly)?.received[0]?.text,
    );
    expect(text).toMatch(/F1 \(med\) Rounding on odd prices at price.ts:1/);
    core.settings.set({ key: 'requirements.review', value: false, scope: { scope: 'space', id: spaceId } });
    const wf = core.workflows.save({
      yaml: 'name: R\nphases:\n  - name: Review\n    requirements: [review]\n',
    });
    const state = await core.workflows.setForSpace({ spaceId, workflowId: wf.id });
    expect(state.finished).toBe(true);
  });

  it('runs inside Ship as draft PR right after the work is committed', async () => {
    const r = reviewer();
    f = await makeFixture({ script: r.script });
    const { core, spaceId, database } = f;
    database.sqlite.prepare("update spaces set decide_mode = 'auto' where id = ?").run(spaceId);
    await core.workflows.setForSpace({ spaceId, workflowId: SHIP_DRAFT_PR_ID });
    await core.ai.runtime.send(spaceId, { text: 'Plan it' });
    await waitForAsync(async () => (await core.workflows.state({ spaceId })).current === 1);
    await f.commit('price.ts', 'y\n');
    await core.workflows.check({ spaceId });
    await core.reviews.idle();
    await waitForAsync(async () => r.prompts.length === 1);
    // Decide for me sends the findings to the agent by itself.
    await waitForAsync(async () =>
      [...f!.fake.sessions.values()].some((s) => s.received.some((m) => m.text.includes('the review found'))),
    );
  });
});
