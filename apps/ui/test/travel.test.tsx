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
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { HoldNotice } from '../src/travel/HoldNotice';
import { useTravel } from '../src/travel/useTravel';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
let base: string | undefined;
const homeBefore = process.env.HOME;
const slow = { timeout: 8000 };
const REMOTE = 'git@fakehost.invalid:acme/web.git';
const env = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};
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
    features: { ...DEFAULT_FEATURES, travel: true },
    spaceOverview: {},
    dialog: null,
  });
  useTravel.setState({ outboxOpen: false, error: null });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
  process.env.HOME = homeBefore;
  if (base) rmSync(base, { recursive: true, force: true });
});

async function repo(): Promise<string> {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-ui-travel-')));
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

describe('Travel mode', () => {
  it('shows Offline, keeps the PR you asked for in the Outbox and sends it after you confirm', async () => {
    const net = { up: true };
    const host = createFakeCodeHost();
    engine = startTestEngine({
      mode: 'ai',
      folder: await repo(),
      remoteUrl: REMOTE,
      codeHost: host,
      checksRunner: passing,
      probe: async () => net.up,
    });
    engine.core.settings.set({ key: 'features.travel', value: true });
    engine.core.projects.update({ projectId: engine.projectId, commands: { checks: 'pnpm test' } });
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);

    net.up = false;
    await engine.core.travel.connectivity.check();
    await act(() => useTravel.getState().refresh());
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    expect(within(status).getByRole('button', { name: 'Offline' })).toBeTruthy();

    // Open the PR from the space: it waits in the Outbox instead.
    act(() => useUi.getState().go({ space: engine!.spaceId }));
    await screen.findByRole('heading', { level: 1, name: 'Yearly price' });
    expect(await screen.findByText(/You're offline\. Messages wait here/, {}, slow)).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', { name: 'Open a draft PR' }, slow));
    const dialog = await screen.findByRole('dialog', { name: 'Open a draft PR' });
    await waitFor(
      () => expect((within(dialog).getByLabelText('Title') as HTMLInputElement).value).toBe('Yearly price'),
      slow,
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Open draft PR' }));
    await waitFor(() => expect(engine!.core.outbox.count()).toBe(1), slow);
    expect(host.prs).toEqual([]);
    await act(() => useTravel.getState().refresh());
    await userEvent.click(within(status).getByRole('button', { name: 'Outbox 1' }));
    let outbox = await screen.findByRole('dialog', { name: 'Outbox' });
    expect(within(outbox).getByText('Open a draft PR: Yearly price')).toBeTruthy();
    expect((within(outbox).getByRole('button', { name: 'Send…' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(within(outbox).getByRole('button', { name: 'Done' }));

    // Back online: nothing goes by itself.
    net.up = true;
    await engine.core.travel.connectivity.check();
    await engine.core.travel.connectivity.check();
    await act(() => useTravel.getState().refresh());
    expect(within(status).queryByRole('button', { name: 'Offline' })).toBeNull();
    expect(host.prs).toEqual([]);

    // Send, then confirm: the checks, the push and the draft PR.
    await userEvent.click(within(status).getByRole('button', { name: 'Outbox 1' }));
    outbox = await screen.findByRole('dialog', { name: 'Outbox' });
    await userEvent.click(within(outbox).getByRole('button', { name: 'Send…' }));
    // The confirm names this one item and says what leaving the Mac does for it.
    const confirm = await screen.findByRole('dialog', { name: 'Open a draft PR: Yearly price?' });
    expect(within(confirm).getByText(/The other items stay in the Outbox/)).toBeTruthy();
    expect(
      within(confirm).getByText(/Runs the checks, pushes the exact commit and opens a draft PR/),
    ).toBeTruthy();
    expect(host.prs).toEqual([]);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Open the draft PR' }));
    await waitFor(() => expect(host.prs).toHaveLength(1), slow);
    expect(host.prs[0]).toMatchObject({ draft: true, head: 'yearly-price' });
    await waitFor(() => expect(within(outbox).getByText('Sent')).toBeTruthy(), slow);
  }, 30_000);

  it('switches low-bandwidth mode and gets ready to travel from Settings', async () => {
    engine = startTestEngine({ probe: async () => true });
    engine.core.settings.set({ key: 'features.travel', value: true });
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => {
      useUi.getState().setSettingsSection('travel');
      useUi.getState().go({ view: 'settings' });
    });
    await screen.findByRole('heading', { level: 2, name: 'Travel' });
    await userEvent.click(await screen.findByRole('switch', { name: 'Low-bandwidth mode' }, slow));
    await waitFor(() => expect(engine!.core.travel.lowBandwidth()).toBe(true), slow);
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    expect(await within(status).findByRole('button', { name: 'Low bandwidth' }, slow)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Prepare' }));
    expect(await screen.findByLabelText('Get ready to travel report', {}, slow)).toBeTruthy();
    expect(screen.getByText(/Ready to go|Some things need you before you go|No active spaces/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Empty' })).toBeTruthy();
  }, 30_000);

  it('says when a usage limit holds the space, with Carry on now', async () => {
    engine = startTestEngine({ mode: 'ai', fake: { plan: { limited: true, label: 'Plan with limits' } } });
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    await engine.core.ai.runtime.send(engine.spaceId, { text: 'Build it [limit]' });
    await waitFor(() => expect(engine!.core.limits.list()).toHaveLength(1), slow);
    act(() => useUi.getState().go({ space: engine!.spaceId }));
    expect(
      await screen.findByText(/Claude's 5-hour limit is used up\. This space carries on at/, {}, slow),
    ).toBeTruthy();
    // The notice above the message box (the Inbox card offers the same choice).
    const notice = screen.getByText(/This space carries on at/).closest('[role="status"]') as HTMLElement;
    await userEvent.click(within(notice).getByRole('button', { name: 'Carry on now' }));
    await waitFor(() => expect(engine!.core.limits.list()).toEqual([]), slow);
  }, 30_000);
});

describe('usage hold notice', () => {
  it('can be dismissed, and a later pause shows again', async () => {
    const hold = {
      reason: 'usage_limit' as const,
      provider: 'claude',
      limit: '5-hour limit',
      until: Date.now() + 3_600_000,
      resetsAt: Date.now() + 3_600_000,
      unlimited: false,
    };
    const { rerender } = render(<HoldNotice hold={hold} agent="Claude" />);
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/limit is used up/)).toBeNull();
    rerender(<HoldNotice hold={{ ...hold, until: hold.until + 60_000 }} agent="Claude" />);
    expect(screen.getByText(/limit is used up/)).toBeTruthy();
  });
});

describe('budget hold notice', () => {
  it('says which budget is reached and where to choose', () => {
    render(
      <HoldNotice hold={{ reason: 'budget', scope: 'app', limitUsd: 1000, spentUsd: 1012 }} agent="Claude" />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      'The monthly AI budget of $1,000 is reached. Messages wait here until you raise it or carry on once.',
    );
  });
});
