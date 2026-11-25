import { createFakeCodeHost } from '@strukt/providers/testing';
import type { PreviewSeen } from '@strukt/shared';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PortCapture, VerifyPort } from '../src';
import { makeFixture, waitForAsync, type Fixture } from './fixture';

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

/** A checks browser that writes placeholder screenshots and reports what it was asked. */
export function fakePort(probe: (url: string) => PreviewSeen = (url) => ({ url, state: 'ready' })) {
  const captures: PortCapture[] = [];
  let ratio = 0;
  const port: VerifyPort & { captures: PortCapture[]; setDiff(r: number): void } = {
    captures,
    setDiff: (r) => void (ratio = r),
    async capture(req) {
      captures.push(req);
      mkdirSync(req.outDir, { recursive: true });
      const shots = req.sizes.map((size) => {
        const file = path.join(req.outDir, `${req.name}-${size.width}x${size.height}.png`);
        writeFileSync(file, 'png');
        return { size, path: file, status: 200 };
      });
      let gif: string | null = null;
      if (req.record) {
        gif = path.join(req.outDir, `${req.name}-flow.gif`);
        writeFileSync(gif, 'GIF89a');
      }
      return { shots, gif, video: null, faked: [], pageErrors: [] };
    },
    async probe(url) {
      return probe(url);
    },
    async diff() {
      return { ratio, box: ratio ? { x: 10, y: 20, width: 100, height: 50 } : null, width: 390, height: 844 };
    },
    async crop(src, _box, dest) {
      copyFileSync(src, dest);
    },
    browser: () => ({ installed: true, video: false, version: 'test', bytes: null }),
    async install() {
      return { installed: true, video: false, version: 'test', bytes: null };
    },
  };
  return port;
}

async function setup(opts: { previews?: boolean; probe?: (url: string) => PreviewSeen } = {}) {
  const host = createFakeCodeHost({ previews: opts.previews ?? true });
  const port = fakePort(opts.probe);
  f = await makeFixture({
    codeHost: host,
    core: () => ({ verify: port, previewWaitMs: 150, previewEveryMs: 20 }),
  });
  // A workflow with only the verification requirements, so each test reads them directly.
  const wf = f.core.workflows.save({
    yaml: 'name: Check\nphases:\n  - name: Check it\n    requirements: [preview, visual_match]\n',
  });
  await f.core.workflows.setForSpace({ spaceId: f.spaceId, workflowId: wf.id });
  return { fx: f, host, port };
}

const requirements = async (fx: Fixture) =>
  (await fx.core.workflows.check({ spaceId: fx.spaceId })).phases[0]!.requirements.map((g) => [
    g.requirement,
    g.status,
    g.reason,
  ]);

async function openPr(fx: Fixture) {
  await fx.core.prs.open({ spaceId: fx.spaceId, title: 'Yearly price', body: 'B' });
}

describe('the preview check', () => {
  it('fails when the preview is older than the commit, and passes on its own preview', async () => {
    const { fx, host, port } = await setup();
    const { core, spaceId } = fx;
    const sha = await fx.commit('Price.tsx', 'export const Price = () => null;\n');
    expect((await requirements(fx))[0]).toEqual([
      'preview',
      'pending',
      'Checked once the commit is pushed and its preview is up.',
    ]);
    await openPr(fx);
    host.setPreview('feat-x', {
      url: 'https://feat-x.preview.invalid/?t=secret',
      state: 'ready',
      sha: 'abc1234aaa',
    });
    await core.workflows.check({ spaceId });
    await core.verification.idle();
    const [preview] = await requirements(fx);
    expect(preview![1]).toBe('failed');
    expect(preview![2]).toMatch(
      new RegExp(`^The preview at feat-x.preview.invalid is of abc1234, older than ${sha.slice(0, 7)}`),
    );
    expect(port.captures).toEqual([]);
    const view = await core.verification.state({ spaceId });
    // Links are kept without their query string (it can hold preview tokens).
    expect(view.preview).toMatchObject({ status: 'failed', previewUrl: 'https://feat-x.preview.invalid/' });

    // The commit's own preview: screenshots at the three default sizes.
    host.setPreview('feat-x', { url: 'https://feat-x.preview.invalid/', state: 'ready', sha });
    await core.verification.run({ spaceId });
    await core.verification.idle();
    expect((await requirements(fx))[0]).toEqual([
      'preview',
      'passed',
      `Checked on ${sha.slice(0, 7)}'s preview at 3 sizes.`,
    ]);
    expect(
      port.captures.map((c) => [c.url, c.sizes.map((s) => `${s.width}x${s.height}`), c.spaceId]),
    ).toEqual([['https://feat-x.preview.invalid/', ['375x812', '820x1180', '1280x800'], spaceId]]);
    // Screenshots are kept in the space's notes folder, never on the branch.
    expect(port.captures[0]!.outDir).toBe(
      path.join(fx.worktree, '.strukt', 'local', 'evidence', sha.slice(0, 7)),
    );
    expect((await fx.run(fx.worktree, 'status', '--porcelain')).trim()).toBe('');
  });

  it('waits for a deploy, then says nothing appeared', async () => {
    const { fx, host } = await setup();
    await fx.commit('Price.tsx', 'x\n');
    await openPr(fx);
    host.setPreview('feat-x', { url: 'https://feat-x.preview.invalid/', state: 'building' });
    await fx.core.workflows.check({ spaceId: fx.spaceId });
    await fx.core.verification.idle();
    expect((await requirements(fx))[0]![2]).toMatch(/still deploying at feat-x.preview.invalid\. Waited/);
  });

  it('reads previews from the environment’s URL template', async () => {
    const seen: string[] = [];
    const { fx, port } = await setup({
      previews: false,
      probe: (url) => (seen.push(url), { url, state: 'ready' }),
    });
    const env = fx.core.environments.list({ projectId: fx.projectId })[0]!;
    await fx.core.environments.update({
      environmentId: env.id,
      previewUrlTemplate: 'https://{slug}.preview.invalid/?v={short}',
      queryParams: { lang: 'en' },
    });
    const sha = await fx.commit('Price.tsx', 'x\n');
    await openPr(fx);
    await fx.core.workflows.check({ spaceId: fx.spaceId });
    await fx.core.verification.idle();
    expect(seen).toEqual([`https://feat-x.preview.invalid/?v=${sha.slice(0, 7)}`]);
    expect((await requirements(fx))[0]![1]).toBe('passed');
    expect(port.captures[0]!.url).toBe(`https://feat-x.preview.invalid/?v=${sha.slice(0, 7)}&lang=en`);
  });

  it("can't tell a preview's commit without the commit in its URL or a header", async () => {
    const { fx } = await setup({ previews: false });
    const env = fx.core.environments.list({ projectId: fx.projectId })[0]!;
    await fx.core.environments.update({
      environmentId: env.id,
      previewUrlTemplate: 'https://{slug}.preview.invalid',
    });
    await fx.commit('Price.tsx', 'x\n');
    await openPr(fx);
    await fx.core.workflows.check({ spaceId: fx.spaceId });
    await fx.core.verification.idle();
    const [preview] = await fx.core.workflows
      .check({ spaceId: fx.spaceId })
      .then((s) => s.phases[0]!.requirements);
    expect(preview).toMatchObject({ status: 'waiting', action: 'run' });
    expect(preview!.reason).toMatch(/can't tell which commit.*\{sha\}/);
  });

  it('passes without running only for a listed reason', async () => {
    const { fx } = await setup({ previews: false });
    const { core } = fx;
    // No preview set up.
    await fx.commit('Price.tsx', 'x\n');
    expect((await requirements(fx))[0]!.slice(0, 2)).toEqual(['preview', 'skipped']);
    expect((await requirements(fx))[0]![2]).toMatch(/No preview is set up/);
    // Not a UI change.
    await fx.run(fx.worktree, 'reset', '-q', '--hard', 'HEAD~1');
    await fx.commit('NOTES.md', 'x\n');
    expect((await requirements(fx))[0]).toEqual([
      'preview',
      'skipped',
      "Not a UI change: only files that aren't UI (1).",
    ]);
    // Turned off for the project.
    await fx.commit('Price.tsx', 'x\n');
    core.settings.set({ key: 'verify.preview', value: false, scope: { scope: 'project', id: fx.projectId } });
    expect((await requirements(fx))[0]).toEqual(['preview', 'skipped', 'Turned off.']);
  });

  it('skips for one commit after you confirm it has no visual change', async () => {
    const { fx, host } = await setup();
    const { core, spaceId } = fx;
    const sha = await fx.commit('Price.tsx', 'x\n');
    await openPr(fx);
    host.setPreview('feat-x', { url: 'https://p.invalid/', state: 'ready', sha: 'abc1234aaa' });
    await core.workflows.check({ spaceId });
    await core.verification.idle();
    const s = await core.verification.confirm({ spaceId, requirement: 'preview' });
    expect(s.phases[0]!.requirements[0]).toMatchObject({
      status: 'skipped',
      reason: `You confirmed ${sha.slice(0, 7)} has no visual change.`,
    });
    // A new commit is checked again.
    await fx.commit('Price.tsx', 'y\n');
    expect((await requirements(fx))[0]![1]).not.toBe('skipped');
  });
});

describe('the visual match', () => {
  it('compares each size with the reference within the tolerance', async () => {
    const { fx, host, port } = await setup();
    const { core, spaceId } = fx;
    expect((await requirements(fx))[1]).toEqual(['visual_match', 'pending', 'No commits yet.']);
    const sha = await fx.commit('Price.tsx', 'x\n');
    expect((await requirements(fx))[1]).toEqual([
      'visual_match',
      'skipped',
      'No visual reference for this project.',
    ]);
    core.references.add({
      projectId: fx.projectId,
      kind: 'site',
      name: 'Pricing prototype',
      src: 'https://design.invalid/proto',
      role: 'source',
      sizes: '375×812, 1280×800',
    });
    await openPr(fx);
    host.setPreview('feat-x', { url: 'https://p.invalid/', state: 'ready', sha });
    port.setDiff(0.024);
    await core.workflows.check({ spaceId });
    await core.verification.idle();
    await core.workflows.check({ spaceId });
    await core.verification.idle();
    // The design reference's breakpoints are the sizes when the project names none.
    expect(port.captures.map((c) => [c.name, c.url, c.sizes.length])).toEqual([
      ['after', 'https://p.invalid/', 2],
      ['design', 'https://design.invalid/proto', 2],
    ]);
    const [, visual] = await core.workflows.check({ spaceId }).then((s) => s.phases[0]!.requirements);
    expect(visual).toMatchObject({
      status: 'failed',
      action: 'confirm',
      reason:
        '375×812 differs by 2.4%, 1280×800 differs by 2.4% (tolerance 0.2%). Fix it, or confirm the difference is intended.',
    });
    core.settings.set({ key: 'verify.tolerance', value: 5 });
    await core.verification.run({ spaceId });
    await core.verification.idle();
    expect((await requirements(fx))[1]).toEqual([
      'visual_match',
      'passed',
      'Within 5% of Pricing prototype at every size.',
    ]);
    const view = await core.verification.state({ spaceId });
    expect(view.visual!.shots.map((s) => [s.role, s.size, s.diffPercent])).toEqual([
      ['design', '375×812', 2.4],
      ['design', '1280×800', 2.4],
    ]);
    // Confirming the difference is intended skips it for this commit.
    core.settings.set({ key: 'verify.tolerance', value: 0.1 });
    const after = await core.verification.confirm({ spaceId, requirement: 'visual_match' });
    expect(after.phases[0]!.requirements[1]).toMatchObject({ status: 'skipped' });
  });
});

describe('evidence', () => {
  it('puts a evidence section at three sizes in the PR after you confirm', async () => {
    const host = createFakeCodeHost({ previews: true });
    const port = fakePort();
    f = await makeFixture({
      codeHost: host,
      core: () => ({ verify: port, previewWaitMs: 150, previewEveryMs: 20 }),
    });
    const { core, spaceId } = f;
    const wf = core.workflows.save({
      yaml: 'name: Check\nphases:\n  - name: Check it\n    requirements: [preview, visual_match, pr_evidence]\n',
    });
    await core.workflows.setForSpace({ spaceId, workflowId: wf.id });
    const sha = await f.commit('Price.tsx', 'x\n');
    await core.prs.open({ spaceId, title: 'Yearly price', body: '## What changed\nA.\n' });
    host.setPreview('feat-x', { url: 'https://p.invalid/', state: 'ready', sha });
    await core.workflows.check({ spaceId });
    await core.verification.idle();
    await core.workflows.check({ spaceId });
    const card = core.inbox.list({ spaceId }).find((c) => c.title === 'Upload evidence to PR #1?');
    expect(card).toBeDefined();
    // Nothing is uploaded before you confirm.
    expect(host.uploads).toEqual([]);
    core.inbox.answer({ cardId: card!.id, choice: 0 });
    const state = await waitForAsync(async () => {
      const s = await core.workflows.check({ spaceId });
      return s.phases[0]!.requirements[2]!.status === 'passed' && s;
    });
    expect(state.phases[0]!.requirements[2]!.reason).toBe('Evidence at 3 sizes in PR #1.');
    const body = host.prs[0]!.body!;
    expect(body).toMatch(/^## What changed\nA\.\n\n## Evidence\n/);
    expect(body.match(/^### \d+×\d+$/gm)).toEqual(['### 375×812', '### 820×1180', '### 1280×800']);
    expect(body).toContain('![After at 375×812](https://fakehost.invalid/images/after-375x812.png)');
    expect(host.uploads.map((u) => u.contentType)).toEqual(Array(3).fill('image/png'));
  });

  it('turns evidence into a to-do on a host without uploads', async () => {
    const host = createFakeCodeHost({ previews: true, noImages: true });
    f = await makeFixture({
      codeHost: host,
      core: () => ({ verify: fakePort(), previewWaitMs: 150, previewEveryMs: 20 }),
    });
    const fx = f;
    const wf = fx.core.workflows.save({
      yaml: 'name: P\nphases:\n  - name: P\n    requirements: [preview, pr_evidence]\n',
    });
    await fx.core.workflows.setForSpace({ spaceId: fx.spaceId, workflowId: wf.id });
    const sha = await fx.commit('Price.tsx', 'x\n');
    await openPr(fx);
    host.setPreview('feat-x', { url: 'https://p.invalid/', state: 'ready', sha });
    await fx.core.workflows.check({ spaceId: fx.spaceId });
    await fx.core.verification.idle();
    const s = await fx.core.workflows.check({ spaceId: fx.spaceId });
    expect(s.phases[0]!.requirements[1]).toMatchObject({ status: 'skipped' });
    expect(fx.core.inbox.list({ spaceId: fx.spaceId }).map((c) => c.title)).toContain(
      'Add the evidence to PR #1 by hand',
    );
  });
});

describe('CMS previews', () => {
  it("opens the preview with the CMS workspace's preview token", async () => {
    const host = createFakeCodeHost({ previews: true });
    const port = fakePort();
    f = await makeFixture({
      codeHost: host,
      core: () => ({ verify: port, previewWaitMs: 150, previewEveryMs: 20 }),
      providers: (r) =>
        r.register(
          { kind: 'cms', id: 'cms', displayName: 'Content', auth: 'none', tested: true },
          {
            id: 'cms',
            displayName: 'Content',
            capabilities: new Set(['previewToken']),
            previewToken: async (ws) => `tok-${ws}`,
          },
        ),
    });
    const { core, spaceId, projectId } = f;
    const env = core.environments.list({ projectId })[0]!;
    await core.environments.update({ environmentId: env.id, cmsWorkspace: 'release-12' });
    core.database.sqlite.prepare('update spaces set environment_id = ? where id = ?').run(env.id, spaceId);
    core.settings.set({ key: 'verify.cmsTokenParam', value: '_preview' });
    const sha = await f.commit('Price.tsx', 'x\n');
    await core.prs.open({ spaceId, title: 'T', body: 'B' });
    host.setPreview('feat-x', { url: 'https://p.invalid/', state: 'ready', sha });
    await core.verification.run({ spaceId });
    await core.verification.idle();
    expect(port.captures[0]!.url).toBe('https://p.invalid/?_preview=tok-release-12');
    // Never kept: the stored link has no query string.
    expect((await core.verification.state({ spaceId })).preview!.previewUrl).toBe('https://p.invalid/');
  });
});
