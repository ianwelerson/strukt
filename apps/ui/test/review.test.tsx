import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChecksRunner } from '@strukt/core';
import { git } from '@strukt/git';
import { createFakeCodeHost } from '@strukt/providers/testing';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { ErrorWithLines } from '../src/review/PrDialogs';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
let base: string | undefined;
const homeBefore = process.env.HOME;
// Opening a PR commits, pushes and runs checks for real; under the full suite's parallel load
// that can take several times as long as on its own.
const slow = { timeout: 20_000 };
const REMOTE = 'git@fakehost.invalid:acme/web.git';
const env = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};

/** Passes every check (the real runner is @strukt/verify's, in the daemon). */
const passing: ChecksRunner = async (req) => ({
  status: 'passed',
  commands: req.commands.map((command) => ({
    command,
    status: 'passed',
    exitCode: 0,
    durationMs: 1,
    tail: '',
  })),
  rewrote: [],
});

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'home' },
    sidebar: { space: 'rail' },
    peek: false,
    focus: false,
    switcherOpen: false,
    features: { ...DEFAULT_FEATURES },
    spaceOverview: {},
    dialog: null,
  });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
  process.env.HOME = homeBefore;
  if (base) rmSync(base, { recursive: true, force: true });
});

/** A repo on branch yearly-price with one commit, whose remote the fake code host owns. */
async function repo(): Promise<string> {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-ui-pr-')));
  process.env.HOME = base;
  const run = (cwd: string, ...args: string[]) => git(args, { cwd, env: { ...env, HOME: base! } });
  const remote = path.join(base, 'remote.git');
  const folder = path.join(base, 'repo');
  mkdirSync(folder);
  await run(base, 'init', '-q', '--bare', '-b', 'main', remote);
  writeFileSync(path.join(base, '.gitconfig'), `[url "${remote}"]\n\tinsteadOf = ${REMOTE}\n`);
  await run(folder, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(folder, 'README.md'), '# r\n');
  await run(folder, 'add', '.');
  await run(folder, 'commit', '-qm', 'init');
  await run(folder, 'remote', 'add', 'origin', REMOTE);
  await run(folder, 'push', '-q', 'origin', 'main');
  await run(folder, 'fetch', '-q', 'origin');
  await run(folder, 'switch', '-q', '-c', 'yearly-price');
  writeFileSync(path.join(folder, 'price.ts'), 'export const yearly = 990;\n');
  await run(folder, 'add', '.');
  await run(folder, 'commit', '-qm', 'Show the yearly price per month');
  return folder;
}

async function openSpace(e: TestEngine) {
  render(<App />);
  await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
  act(() => useUi.getState().go({ space: e.spaceId }));
  await screen.findByRole('heading', { level: 1, name: 'Yearly price' }, slow);
}

describe('Review and PR', () => {
  it('opens a draft PR from the header after you confirm it, then offers Mark ready', async () => {
    const host = createFakeCodeHost();
    engine = startTestEngine({
      mode: 'ai',
      folder: await repo(),
      remoteUrl: REMOTE,
      codeHost: host,
      checksRunner: passing,
    });
    engine.core.projects.update({ projectId: engine.projectId, commands: { checks: 'pnpm test' } });
    await openSpace(engine);

    await userEvent.click(await screen.findByRole('button', { name: 'Open a draft PR' }, slow));
    const dialog = await screen.findByRole('dialog', { name: 'Open a draft PR' }, slow);
    await waitFor(
      () => expect((within(dialog).getByLabelText('Title') as HTMLInputElement).value).toBe('Yearly price'),
      slow,
    );
    expect((within(dialog).getByLabelText('Description') as HTMLTextAreaElement).value).toMatch(
      /## How to test/,
    );
    expect(within(dialog).getByText(/pnpm test/)).toBeTruthy();
    expect(within(dialog).getByText(/Opened as a draft from your Fake code host account/)).toBeTruthy();
    expect(host.prs).toEqual([]);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Open draft PR' }));

    await waitFor(() => expect(host.prs).toHaveLength(1), slow);
    expect(host.prs[0]).toMatchObject({ draft: true, head: 'yearly-price', base: 'main' });
    const panel = await screen.findByRole('region', { name: 'Overview' }, slow);
    expect(await within(panel).findByText(/#1 draft/, {}, slow)).toBeTruthy();
    expect(within(panel).getByText('Marking ready and merging are always yours.')).toBeTruthy();

    // Mark ready is yours, and asks first.
    await userEvent.click(await screen.findByRole('button', { name: 'Mark ready…' }, slow));
    const confirm = await screen.findByRole('dialog', { name: 'Mark the PR ready for review?' }, slow);
    expect(host.prs[0]!.draft).toBe(true);
    // No AI review yet: the confirm says what is still open, and the button says anyway.
    expect((await within(confirm).findByRole('note')).textContent).toContain(
      'No AI review of the latest changes',
    );
    await userEvent.click(within(confirm).getByRole('button', { name: 'Mark ready anyway' }));
    await waitFor(() => expect(host.prs[0]!.draft).toBe(false), slow);
  }, 90_000);

  it('shows the phases of Ship as draft PR above the conversation and in the Overview', async () => {
    engine = startTestEngine({ mode: 'ai', folder: await repo(), remoteUrl: REMOTE, checksRunner: passing });
    await engine.core.workflows.setForSpace({ spaceId: engine.spaceId, workflowId: 'ship-draft-pr' });
    await openSpace(engine);
    expect(await screen.findByRole('group', { name: 'Phase 1 of 6: Scope' }, slow)).toBeTruthy();
    act(() => useUi.getState().setOverview(engine!.spaceId, true));
    const panel = await screen.findByRole('region', { name: 'Overview' }, slow);
    expect(await within(panel).findByRole('button', { name: 'Approve the plan' }, slow)).toBeTruthy();
    expect(within(panel).getByRole('list', { name: 'Ship as draft PR phases' })).toBeTruthy();
    await userEvent.click(within(panel).getByRole('button', { name: 'Approve the plan' }));
    // Back in the conversation, the stepper has moved on.
    await userEvent.click(screen.getByRole('tab', { name: 'AI' }));
    await waitFor(() => expect(screen.getByRole('group', { name: /Phase [23] of 6/ })).toBeTruthy(), slow);
  }, 90_000);
});

describe('a new PR after a merge (ADR 0063)', () => {
  it('starts the next iteration on a new branch and lists the merged PR under it', async () => {
    const host = createFakeCodeHost();
    const folder = await repo();
    engine = startTestEngine({
      mode: 'ai',
      folder,
      remoteUrl: REMOTE,
      codeHost: host,
      checksRunner: passing,
    });
    const { core, spaceId } = engine;
    core.projects.update({ projectId: engine.projectId, commands: { checks: 'pnpm test' } });
    await core.prs.open({ spaceId, title: 'Yearly price', body: 'B' });
    // Squash-merged on the code host.
    const run = (...args: string[]) => git(args, { cwd: folder, env: { ...env, HOME: base! } });
    await run('switch', '-q', 'main');
    writeFileSync(path.join(folder, 'price.ts'), 'export const yearly = 990;\n');
    await run('add', '.');
    await run('commit', '-qm', 'Yearly price (#1)');
    await run('push', '-q', 'origin', 'main');
    await run('switch', '-q', 'yearly-price');
    host.prs[0]!.state = 'merged';
    await core.prs.watchAll();
    await openSpace(engine);

    act(() => useUi.getState().setOverview(spaceId, true));
    const panel = await screen.findByRole('region', { name: 'Overview' }, slow);
    await userEvent.click(await within(panel).findByRole('button', { name: 'Start a new PR' }, slow));
    const dialog = await screen.findByRole('dialog', { name: 'Start a new PR?' }, slow);
    expect(
      await within(dialog).findByText(
        /#1 merged into main\. This space moves to a new branch from main/,
        {},
        slow,
      ),
    ).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start iteration 2' }));

    await waitFor(() => expect(core.spaces.get(spaceId).branch).toBe('yearly-price-2'), slow);
    expect(core.spaces.get(spaceId)).toMatchObject({ iteration: 2, pr: null });
    const earlier = await within(panel).findByRole('list', { name: 'Earlier PRs' }, slow);
    expect(within(earlier).getByText('Merged')).toBeTruthy();
    expect(within(earlier).getByText(/Iteration 1, into main/)).toBeTruthy();
    expect(await within(panel).findByText('No PR yet in iteration 2.', {}, slow)).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Open a draft PR' }, slow)).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  }, 90_000);
});

describe('a project with no checks (ADR 0007, 9 November 2026)', () => {
  it('says the push and the PR are yours, and does each only after you confirm it', async () => {
    const host = createFakeCodeHost();
    engine = startTestEngine({ mode: 'ai', folder: await repo(), remoteUrl: REMOTE, codeHost: host });
    engine.core.projects.update({ projectId: engine.projectId, commands: { checks: '' } });
    const remote = path.join(base!, 'remote.git');
    const remoteHas = async () =>
      (
        await git(['rev-parse', '--verify', '--quiet', 'refs/heads/yearly-price'], { cwd: remote }).catch(
          () => '',
        )
      ).trim();
    await openSpace(engine);
    act(() => useUi.getState().setOverview(engine!.spaceId, true));
    const panel = await screen.findByRole('region', { name: 'Overview' }, slow);

    const note = await within(panel).findByRole('note', { name: 'No checks' }, slow);
    expect(note.textContent).toMatch(
      /^No checks set for this project\. Push and open the PR yourself when it's ready\.Set up checks$/,
    );
    expect(within(panel).getByText('No checks set for this project.')).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: 'Run checks' })).toBeNull();
    expect(panel.textContent).not.toContain('undefined');

    // Push asks first, then pushes the branch as it is.
    await userEvent.click(within(panel).getByRole('button', { name: 'Push without checks…' }));
    const confirm = await screen.findByRole('dialog', { name: 'Push yearly-price?' }, slow);
    expect(confirm.textContent).toMatch(/Pushes yearly-price to the project's remote as it is\./);
    expect(confirm.textContent).not.toContain('undefined');
    expect(await remoteHas()).toBe('');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Push' }));
    await waitFor(async () => expect(await remoteHas()).not.toBe(''), slow);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), slow);

    // Open draft PR goes through its dialog, which says there are no checks to wait for.
    await userEvent.click(within(panel).getByRole('button', { name: 'Open draft PR' }));
    const dialog = await screen.findByRole('dialog', { name: 'Open a draft PR' }, slow);
    expect(
      await within(dialog).findByText('No checks set for this project. The push goes as it is.', {}, slow),
    ).toBeTruthy();
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    expect(dialog.textContent).not.toContain('undefined');
    expect(host.prs).toEqual([]);
    await waitFor(
      () => expect((within(dialog).getByLabelText('Title') as HTMLInputElement).value).toBe('Yearly price'),
      slow,
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Open draft PR' }));
    await waitFor(() => expect(host.prs).toHaveLength(1), slow);
    expect(await within(panel).findByRole('button', { name: 'Push newer commits…' }, slow)).toBeTruthy();

    // Set up checks opens the project's Each space settings, where the checks are.
    await userEvent.click(within(panel).getByRole('button', { name: 'Set up checks' }));
    const tab = await screen.findByRole('tab', { name: 'Each space' }, slow);
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByLabelText('Checks')).toBeTruthy();
  }, 90_000);
});

describe('a failed check in a message', () => {
  it('shows the message and the last lines apart', () => {
    const text =
      "Local checks didn't pass on abc1234: pnpm test failed. Nothing was pushed.\n\nLast lines:\nFAIL a.test.ts\nError: Operation not permitted";
    render(<ErrorWithLines text={text} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(
      /^Local checks didn't pass on abc1234: pnpm test failed\. Nothing was pushed\./,
    );
    expect(within(alert).getByLabelText('Last lines').textContent).toBe(
      'FAIL a.test.ts\nError: Operation not permitted',
    );
  });
});
