import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { eq, spaces } from '@strukt/db';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { slugFor } from '../src/projects/NewSpace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
let tmp: string;
let projectId: string;
const slow = { timeout: 8000 };

beforeEach(async () => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'home' },
    sidebar: { space: 'expanded', home: 'expanded' },
    peek: false,
    focus: false,
    switcherOpen: false,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
  useWorkspace.setState({ environments: {}, archived: [], welcomeBack: null });
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-uis-')));
  const repo = join(tmp, 'shop');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'shop', scripts: { dev: 'vite' } }));
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init'], {
    cwd: repo,
  });
  engine = startTestEngine({ spacesRoot: join(tmp, 'spaces') });
  const [project] = await engine.core.projects.add({
    repoPath: repo,
    projects: [{ appPath: '.', name: 'shop', commands: { setup: '' } }],
  });
  projectId = project!.id;
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
  rmSync(tmp, { recursive: true, force: true });
});

const nav = () => screen.getByRole('navigation', { name: 'Main' });

describe('slugFor', () => {
  it('makes the same branch name the engine does', () => {
    expect(slugFor('Yearly price shown as monthly', 'HBR-12')).toBe('hbr-12-yearly-price-shown-as-monthly');
    expect(slugFor('  ')).toBe('space');
  });
});

describe.runIf(process.platform === 'darwin')('New space', () => {
  it('opens with ⌃⌘N, creates a space that opens at once, and shows it ready', async () => {
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    expect(within(nav()).getAllByRole('button', { name: 'New space' }).length).toBeGreaterThan(0);
    fireEvent.keyDown(window, { key: 'n', metaKey: true, ctrlKey: true });
    const dialog = await screen.findByRole('dialog', { name: 'New space' });
    const create = within(dialog).getByRole('button', { name: 'Create and open' });
    expect(create.hasAttribute('disabled')).toBe(true);
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Pricing toggle');
    expect((within(dialog).getByRole('textbox', { name: 'Branch' }) as HTMLInputElement).value).toBe(
      'pricing-toggle',
    );
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Based on' }).textContent).toMatch(/\(main\)/),
    );
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Blank' }));
    expect(within(dialog).queryByRole('textbox', { name: 'Brief' })).toBeNull();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'AI' }));
    await userEvent.click(create);

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New space' })).toBeNull(), slow);
    const route = useUi.getState().route;
    expect('space' in route).toBe(true);
    const spaceId = (route as { space: string }).space;
    expect(screen.getByRole('heading', { level: 1, name: 'Pricing toggle' })).toBeTruthy();
    await engine!.core.spaces.settled(spaceId);
    await waitFor(() => expect(screen.queryByText(/^Setting up Pricing toggle/)).toBeNull(), slow);
    expect(engine!.core.spaces.get(spaceId)).toMatchObject({
      status: 'ready',
      mode: 'ai',
      branch: 'pricing-toggle',
    });

    await userEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    const details = await screen.findByRole('region', { name: 'Overview' }, slow);
    expect(await within(details).findByText('pricing-toggle', {}, slow)).toBeTruthy();
    const ports = engine!.core.spaces.get(spaceId).portStart!;
    expect(within(details).getByText(`${ports}–${String(ports + 9).slice(-2)}`)).toBeTruthy();
    expect(within(details).getByText('Main')).toBeTruthy();
    expect(details.textContent).not.toContain('undefined');
  });

  it('queues it instead of starting, from the dialog', async () => {
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => useUi.getState().openDialog({ kind: 'newSpace' }));
    const dialog = await screen.findByRole('dialog', { name: 'New space' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Later thing');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Queue it instead' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New space' })).toBeNull(), slow);
    expect(engine!.core.queue.list().map((q) => q.title)).toContain('Later thing');
    expect(engine!.core.spaces.list().map((x) => x.title)).not.toContain('Later thing');
  });

  it('offers Queue it instead on a space started while memory is tight', async () => {
    engine!.memory.free = 0.1;
    engine!.governor.sample(Date.now());
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => useUi.getState().openDialog({ kind: 'newSpace' }));
    const dialog = await screen.findByRole('dialog', { name: 'New space' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Tight one');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Blank' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create and open' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New space' })).toBeNull(), slow);
    const banner = await screen.findByRole('button', { name: 'Queue it instead' }, slow);
    const spaceId = (useUi.getState().route as { space: string }).space;
    await userEvent.click(banner);
    await userEvent.click(await screen.findByRole('button', { name: 'Archive and queue' }));
    await waitFor(() => expect(engine!.core.spaces.get(spaceId).status).toBe('archived'), slow);
    expect(engine!.core.queue.list().map((q) => q.title)).toContain('Tight one');
  });

  it('shows a failed setup with its error and retries it', async () => {
    engine!.core.projects.update({ projectId, commands: { setup: '' } });
    const space = engine!.core.spaces.create({
      projectId,
      title: 'Broken',
      branch: 'broken',
      base: 'main',
      status: 'blocked',
    });
    engine!.core.database.db
      .update(spaces)
      .set({ setupError: 'The setup command (pnpm install) exited with 1.' })
      .where(eq(spaces.id, space.id))
      .run();
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => useUi.getState().go({ space: space.id }));
    expect(await screen.findByText('The setup command (pnpm install) exited with 1.')).toBeTruthy();
    expect(screen.getAllByText('Setup failed').length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('button', { name: 'Retry setup' }));
    await engine!.core.spaces.settled(space.id);
    await waitFor(() => expect(engine!.core.spaces.get(space.id).status).toBe('ready'), slow);
  });

  it('renames, archives and restores from the space header', async () => {
    const started = await engine!.core.spaces.start({ projectId, title: 'Keep me', start: 'blank' });
    await engine!.core.spaces.settled(started.id);
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => useUi.getState().go({ space: started.id }));
    await screen.findByRole('heading', { level: 1, name: 'Keep me' });

    await userEvent.click(screen.getByRole('button', { name: 'More for this space' }));
    // The editor's own settings live here, not beside the activity bar's side bar toggle.
    expect(await screen.findByRole('menuitem', { name: 'Editor settings' })).toBeTruthy();
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const rename = await screen.findByRole('dialog', { name: 'Rename space' });
    const box = within(rename).getByRole('textbox', { name: 'Title' });
    await userEvent.clear(box);
    await userEvent.type(box, 'Kept');
    await userEvent.click(within(rename).getByRole('button', { name: 'Rename' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Kept' })).toBeTruthy();
    expect(engine!.core.spaces.get(started.id).branch).toBe('keep-me');

    await userEvent.click(screen.getByRole('button', { name: 'More for this space' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    const confirm = await screen.findByRole('dialog', { name: 'Archive Kept?' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Archive' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Archived' })).toBeTruthy();
    await engine!.core.spaces.settled(started.id);
    expect(within(nav()).queryByText('Kept')).toBeNull();
    await userEvent.click(within(nav()).getByRole('button', { name: /History/ }));
    expect(within(nav()).getByText('Kept')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(engine!.core.spaces.get(started.id).status).not.toBe('archived'), slow);
    await engine!.core.spaces.settled(started.id);
    expect(engine!.core.spaces.get(started.id).status).toBe('ready');
  });

  it('links a ticket, marks priority, and opens Space settings and Create a ticket', async () => {
    const started = await engine!.core.spaces.start({ projectId, title: 'Link me', start: 'blank' });
    await engine!.core.spaces.settled(started.id);
    useUi.setState({ spaceOverview: { [started.id]: true } });
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => useUi.getState().go({ space: started.id }));
    await screen.findByRole('heading', { level: 1, name: 'Link me' });

    // Link a ticket from More, then the row shows it.
    await userEvent.click(screen.getByRole('button', { name: 'More for this space' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Link a ticket' }));
    const link = await screen.findByRole('dialog', { name: 'Link a ticket' });
    await userEvent.type(within(link).getByRole('textbox', { name: 'Ticket' }), 'HBR-7');
    await userEvent.click(within(link).getByRole('button', { name: 'Link ticket' }));
    await waitFor(() => expect(screen.getByTestId('space-row').textContent).toContain('HBR-7'), slow);

    // Priority: a flag beside the state, which removes it again.
    await userEvent.click(screen.getByRole('button', { name: 'More for this space' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Mark as priority' }));
    const flag = await screen.findByRole('button', { name: 'Priority, click to remove' }, slow);
    await userEvent.click(flag);
    await waitFor(
      () => expect(screen.queryByRole('button', { name: 'Priority, click to remove' })).toBeNull(),
      slow,
    );

    // Space settings open on the Overview, in words with no gaps.
    const overview = await screen.findByRole('region', { name: 'Overview' }, slow);
    await userEvent.click(within(overview).getByRole('button', { name: 'Space settings' }));
    const settings = await within(overview).findByRole('region', { name: 'Settings for this space' });
    expect(settings.textContent).not.toMatch(/undefined|NaN|\[object Object\]/);

    // Create a ticket opens its dialog.
    await userEvent.click(screen.getByRole('button', { name: 'More for this space' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Create a ticket' }));
    await waitFor(() =>
      expect(useUi.getState().dialog).toEqual({ kind: 'createTicket', spaceId: started.id }),
    );
  });

  it('asks Welcome back after a crash and keeps the spaces paused when you say so', async () => {
    const s = engine!.core.spaces.create({
      projectId,
      title: 'Was working',
      branch: 'w',
      base: 'main',
      status: 'working',
    });
    const paused = engine!.core.spaces.pauseWorking('daemon_stopped_unexpectedly');
    engine!.core.events.append({ type: 'daemon.recovered', data: { pausedSpaces: paused } });
    render(<App />);
    const dialog = await screen.findByRole('dialog', { name: 'Welcome back' }, slow);
    expect(within(dialog).getByText('Was working')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep paused' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Welcome back' })).toBeNull());
    expect(engine!.core.spaces.welcomeBack()).toBeNull();
    expect(engine!.core.spaces.get(s.id).status).toBe('paused');
  });
});
