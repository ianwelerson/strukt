/**
 * Settings › Projects (R3-6): the logo picked from the repo with Use the detected icon under it,
 * the config space line under settings saved in the repo, and Remove from Strukt with its check
 * and push picker.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { ConfigSpaceNote, type ConfigSpaceStatus } from '../src/projects/ConfigSpace';
import { RemoveProjectDialog, type RemovalCheck } from '../src/projects/RemoveProject';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

const slow = { timeout: 10000 };
let engine: TestEngine | undefined;
const original = window.strukt;

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'projects',
    settingsProject: null,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
  window.strukt = original;
});

const STATUS: ConfigSpaceStatus = {
  projectId: 'p1',
  available: true,
  space: {
    id: 'spc_cfg',
    title: 'Project config',
    branch: 'strukt/config',
    status: 'ready',
    ready: true,
    pr: { url: 'https://example.invalid/pr/4', key: '#4' },
  },
  waiting: [{ path: 'project.json', state: 'committed' }],
  toAdd: ['icons/project.png'],
  conflicts: [],
  candidates: [],
};

const bridgeWith = (query: (path: string, input: unknown) => unknown, write = vi.fn()) => {
  window.strukt = {
    ...original!,
    query: vi.fn(async (path: string, input: unknown) => query(path, input)) as never,
    write: write as never,
    onEngineEvent: () => () => {},
  };
  return write;
};

describe('the config space line', () => {
  it('offers to add a setting’s file to the open config space', async () => {
    const write = bridgeWith(
      () => STATUS,
      vi.fn(async () => ({
        spaceId: 'spc_cfg',
        title: 'Project config',
        branch: 'strukt/config',
        started: false,
        files: ['icons/project.png'],
      })),
    );
    render(<ConfigSpaceNote projectId="p1" paths={['icons/project.png', 'project.json']} />);
    expect(await screen.findByText('Not in the config space yet.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Add to the config space' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add to the config space' });
    expect(within(dialog).getByText('.strukt/icons/project.png')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add 1 file' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('configSpace.add', {
        projectId: 'p1',
        paths: ['icons/project.png'],
        confirmed: true,
      }),
    );
  });

  it('says when the files are in the config space already, with a way to open it', async () => {
    bridgeWith(() => STATUS);
    render(<ConfigSpaceNote projectId="p1" paths={['project.json']} />);
    expect(await screen.findByText('Committed in the config space, Project config, PR #4.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Open the space' }));
    expect(useUi.getState().route).toMatchObject({ space: 'spc_cfg' });
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('shows nothing when the repo has the files as they are', async () => {
    bridgeWith(() => STATUS);
    const { container } = render(<ConfigSpaceNote projectId="p1" paths={['mcp.json']} />);
    await act(async () => {});
    expect(container.textContent).toBe('');
  });
});

const CHECK: RemovalCheck = {
  projectId: 'p1',
  name: 'shop',
  repoPath: '/Users/me/code/shop',
  sharedRepo: false,
  spaces: {
    open: [
      { id: 's1', title: 'Pricing', branch: 'pricing', folder: '/Users/me/.strukt/spaces/pricing' },
      { id: 's2', title: 'Login fix', branch: 'login-fix', folder: '/Users/me/.strukt/spaces/login-fix' },
    ],
    archived: 1,
    busy: [],
  },
  dirty: [
    {
      path: '/Users/me/.strukt/spaces/pricing',
      label: 'Pricing',
      spaceId: 's1',
      kind: 'space',
      count: 2,
      files: ['src/price.ts', 'notes.md'],
    },
  ],
  branches: [
    {
      name: 'pricing',
      ahead: 3,
      remote: null,
      folder: null,
      spaceId: 's1',
      spaceTitle: 'Pricing',
      pushable: true,
      why: null,
    },
    {
      name: 'login-fix',
      ahead: 1,
      remote: 'origin/login-fix',
      folder: null,
      spaceId: 's2',
      spaceTitle: 'Login fix',
      pushable: true,
      why: null,
    },
    {
      name: 'spike',
      ahead: 2,
      remote: null,
      folder: null,
      spaceId: null,
      spaceTitle: null,
      pushable: false,
      why: 'Not a space’s branch. Push it yourself from the repo.',
    },
  ],
  stashes: 1,
  hasRemote: true,
  clean: false,
};

describe('Remove from Strukt', () => {
  it('lists what stays only on this Mac, pushes the picked branches after a confirm, then removes', async () => {
    const write = bridgeWith(
      () => CHECK,
      vi.fn(async (path: string, input: { spaceId?: string }) => {
        if (path === 'spaces.push' && input.spaceId === 's2')
          throw new Error('Local checks must pass first.');
        return { ok: true };
      }),
    );
    const removed = vi.fn();
    render(<RemoveProjectDialog projectId="p1" name="shop" onClose={() => {}} onRemoved={removed} />);
    const dialog = await screen.findByRole('dialog', { name: 'Remove shop from Strukt?' });
    expect(await within(dialog).findByText('2 files, saved in the repo when archived')).toBeTruthy();
    expect(within(dialog).getByText('~/.strukt/spaces/pricing')).toBeTruthy();
    expect(within(dialog).getByText('1 stash in the repo. It stays there.')).toBeTruthy();
    // Space branches start picked. Others say why they can't be pushed from here.
    const pricing = within(dialog).getByRole('checkbox', { name: 'Push pricing' }) as HTMLInputElement;
    const login = within(dialog).getByRole('checkbox', { name: 'Push login-fix' }) as HTMLInputElement;
    const spike = within(dialog).getByRole('checkbox', { name: 'Push spike' }) as HTMLInputElement;
    expect([pricing.checked, login.checked, spike.checked, spike.disabled]).toEqual([
      true,
      true,
      false,
      true,
    ]);
    expect(within(dialog).getByText('Not a space’s branch. Push it yourself from the repo.')).toBeTruthy();
    expect(dialog.textContent).not.toContain('undefined');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Push selected' }));
    const confirm = await screen.findByRole('dialog', { name: 'Push 2 branches?' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Push 2 branches' }));
    const back = await screen.findByRole('dialog', { name: 'Remove shop from Strukt?' });
    expect(await within(back).findByText('Pushed')).toBeTruthy();
    expect(within(back).getByText('Local checks must pass first.')).toBeTruthy();
    expect(write.mock.calls.filter(([p]) => p === 'spaces.push')).toEqual([
      ['spaces.push', { spaceId: 's1' }],
      ['spaces.push', { spaceId: 's2' }],
    ]);

    await userEvent.click(within(back).getByRole('button', { name: 'Remove from Strukt' }));
    await waitFor(() => expect(removed).toHaveBeenCalled());
    expect(write).toHaveBeenCalledWith('projects.remove', { projectId: 'p1', confirmed: true });
  });

  it('waits for spaces that are still working, and says when nothing is left behind', async () => {
    bridgeWith(() => ({
      ...CHECK,
      dirty: [],
      branches: [],
      stashes: 0,
      clean: true,
      spaces: { ...CHECK.spaces, busy: [{ id: 's1', title: 'Pricing' }] },
    }));
    render(<RemoveProjectDialog projectId="p1" name="shop" onClose={() => {}} onRemoved={() => {}} />);
    const dialog = await screen.findByRole('dialog', { name: 'Remove shop from Strukt?' });
    expect(await within(dialog).findByText(/Nothing is left only on this Mac/)).toBeTruthy();
    expect(within(dialog).getByRole('alert').textContent).toContain(
      'Pricing is still working. Stop it first.',
    );
    expect(within(dialog).getByRole('button', { name: 'Remove from Strukt' }).hasAttribute('disabled')).toBe(
      true,
    );
  });
});

describe('the project logo', () => {
  it('uses an image from the repo in place, and Use the detected icon sits under the button', async () => {
    engine = startTestEngine();
    const root = engine.core.projects.summary(engine.projectId).repoPath;
    mkdirSync(join(root, 'public'), { recursive: true });
    writeFileSync(join(root, 'public', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    render(<App />);
    // The engine's screen replaces the one shown while it starts: look in the main area each time.
    const open = await waitFor(
      () => within(screen.getByRole('main')).getByRole('button', { name: /web/ }),
      slow,
    );
    await userEvent.click(open);
    const panel = await screen.findByRole('tabpanel', { name: 'Repository' });
    expect(within(panel).queryByRole('button', { name: 'Use the detected icon' })).toBeNull();
    await userEvent.click(await within(panel).findByRole('button', { name: 'Use public/logo.svg' }, slow));
    await waitFor(() =>
      expect(engine!.core.projects.summary(engine!.projectId).icon).toEqual({
        kind: 'file',
        path: 'public/logo.svg',
        chosen: true,
      }),
    );
    expect(await within(panel).findByText(/From the repo, public\/logo\.svg\./, {}, slow)).toBeTruthy();
    // The link goes under Choose image…, in the same column, so the row doesn't move.
    const back = await within(panel).findByRole('button', { name: 'Use the detected icon' });
    const choose = within(panel).getByRole('button', { name: 'Choose image…' });
    expect(back.parentElement).toBe(choose.parentElement!.parentElement);
    expect(panel.textContent).not.toContain('undefined');
    await userEvent.click(back);
    await waitFor(() => expect(engine!.core.projects.summary(engine!.projectId).icon?.kind).not.toBe('file'));
  });
});
