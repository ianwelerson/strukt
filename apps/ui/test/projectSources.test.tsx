import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { createFakeCodeHost } from '@strukt/providers/testing';
import type { HostRepo } from '@strukt/providers';
import type { CoreOptions } from '@strukt/core';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

const slow = { timeout: 8000 };
const ID = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};
const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env: { ...process.env, ...ID }, stdio: 'pipe' }).toString();

let engine: TestEngine | undefined;
let root: string;
let code: string;
let bare: string;

const hostRepo = (owner: string, name: string): HostRepo => ({
  host: 'fakehost',
  owner,
  name,
  description: null,
  private: true,
  fork: false,
  archived: false,
  url: `https://fakehost.invalid/${owner}/${name}`,
  defaultBranch: 'main',
  updatedAt: Date.now(),
});

/** A bare repo standing in for one on the host. */
function hosted(owner: string, name: string, commit = true) {
  const dir = join(bare, owner, `${name}.git`);
  mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '--bare', '-b', 'main');
  if (commit) {
    const work = mkdtempSync(join(root, 'work-'));
    sh(work, 'init', '-q', '-b', 'main');
    writeFileSync(join(work, 'package.json'), JSON.stringify({ name, scripts: { dev: 'vite' } }));
    sh(work, 'add', '-A');
    sh(work, 'commit', '-q', '-m', 'init');
    sh(work, 'push', '-q', dir, 'main');
  }
  return dir;
}

/** A starter that makes its folder at once, or one that stops without making it. */
function starterRun(stops = false): NonNullable<CoreOptions['sources']>['run'] {
  return (file, args, options) => {
    const name = args[2]!;
    if (!stops) {
      const dir = join(options.cwd, name);
      mkdirSync(dir);
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, scripts: { dev: 'next dev' } }));
      sh(dir, 'init', '-q', '-b', 'main');
      sh(dir, 'config', 'user.name', 't');
      sh(dir, 'config', 'user.email', 't@t');
    }
    options.onLine(stops ? '◇ Which template?' : 'Success! Created the app');
    return {
      stop() {},
      done: Promise.resolve({
        code: stops ? 1 : 0,
        idle: false,
        timedOut: false,
        stopped: false,
        missing: false,
      }),
    };
  };
}

function host() {
  return createFakeCodeHost({
    repos: [hostRepo('acme', 'web'), hostRepo('acme', 'gone')],
    cloneUrlOf: (r) => join(bare, r.owner, `${r.name}.git`),
    remoteMatch: /\/bare\/(?<owner>[^/]+)\/(?<name>[^/]+)\.git$/,
    makeRepo: (r) => hosted(r.owner, r.name, false),
  });
}

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'home' },
    sidebar: { space: 'rail', home: 'expanded' },
    peek: false,
    focus: false,
    switcherOpen: false,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
  root = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-uisrc-')));
  code = join(root, 'code');
  bare = join(root, 'bare');
  mkdirSync(code);
  mkdirSync(bare);
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
  rmSync(root, { recursive: true, force: true });
});

async function open(kind: 'addProject' | 'createProject', name: string) {
  render(<App />);
  await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
  act(() => useUi.getState().openDialog({ kind }));
  return screen.findByRole('dialog', { name });
}

const NO_UNDEFINED = () => expect(document.body.textContent).not.toContain('undefined');
const searchField = (wizard: HTMLElement) =>
  within(wizard).getByRole('combobox', { name: /^Search your repos/ }) as HTMLInputElement;
const repoList = () => screen.findByRole('listbox', { name: /^Search your repos/ }, slow);

describe('Add a project: Which repository?', () => {
  it('searches your repos, closes the list on a pick, and clones one that isn’t on this Mac', async () => {
    hosted('acme', 'web');
    engine = startTestEngine({ codeHost: host() });
    engine.core.settings.set({ key: 'setup.codeFolder', value: code });
    const wizard = await open('addProject', 'Add a project');
    const field = searchField(wizard);
    await userEvent.click(field);
    const list = await repoList();
    await waitFor(() => expect(within(list).getAllByRole('option')).toHaveLength(2), slow);
    expect(within(list).getByRole('group', { name: 'On Fake code host' })).toBeTruthy();

    // Nothing matches: it says what to do instead.
    await userEvent.type(field, 'zzz');
    expect(await screen.findByText('No repo matches. Paste its link, or choose its folder.')).toBeTruthy();
    await userEvent.clear(field);
    await userEvent.type(field, 'web');
    expect(within(await repoList()).getAllByRole('option')).toHaveLength(1);
    await userEvent.click(within(await repoList()).getByRole('option', { name: /acme\/web/ }));

    // The list closes and the field shows the pick.
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(field.value).toBe('acme/web');
    const card = within(wizard).getByLabelText('Clone acme/web');
    expect(within(card).getByText('Not on this Mac yet.')).toBeTruthy();
    expect(within(card).getByText(`${code}/web`)).toBeTruthy();
    // No clone button in the step: Continue clones, then moves on by itself. Where defaults to
    // the code folder.
    expect(within(card).queryByRole('button', { name: /clone/i })).toBeNull();
    expect(within(card).getByRole('button', { name: 'Where' }).textContent).toContain(code);
    await userEvent.click(within(wizard).getByRole('button', { name: 'Clone and continue' }));
    expect(await within(wizard).findByRole('heading', { name: 'Projects in web' }, slow)).toBeTruthy();
    // One branch only: Environments has nothing to offer, so it isn't a step.
    expect(within(wizard).getByRole('list', { name: 'Steps' }).textContent).not.toContain('Environments');
    // Back shows the repo you cloned, and Continue moves on again.
    await userEvent.click(within(wizard).getByRole('button', { name: 'Back' }));
    expect(within(wizard).getByText('Single repo, npm')).toBeTruthy();
    expect(within(wizard).getByRole('button', { name: 'Continue' }).hasAttribute('disabled')).toBe(false);
    NO_UNDEFINED();
  });

  it('works from the keyboard and reads a repo on this Mac where it is', async () => {
    hosted('acme', 'web');
    sh(code, 'clone', '-q', join(bare, 'acme', 'web.git'), 'web');
    engine = startTestEngine({ codeHost: host() });
    engine.core.settings.set({ key: 'setup.codeFolder', value: code });
    const wizard = await open('addProject', 'Add a project');
    const field = searchField(wizard);
    field.focus();

    // Arrow down opens the list. The repo on this Mac comes first, then the one to clone.
    await userEvent.keyboard('{ArrowDown}');
    const list = await repoList();
    await waitFor(() => expect(within(list).getAllByRole('option')).toHaveLength(2), slow);
    const [web, gone] = within(list).getAllByRole('option');
    expect(within(list).getByRole('group', { name: 'On this Mac' })).toBeTruthy();
    expect(web!.getAttribute('aria-selected')).toBe('true');
    expect(field.getAttribute('aria-activedescendant')).toBe(web!.id);
    await userEvent.keyboard('{ArrowDown}');
    expect(gone!.getAttribute('aria-selected')).toBe('true');
    await userEvent.keyboard('{Enter}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(field.value).toBe('acme/gone');
    expect(within(wizard).getByText('Not on this Mac yet.')).toBeTruthy();

    // Escape closes the list, not the wizard.
    await userEvent.keyboard('{ArrowDown}');
    expect(await repoList()).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Add a project' })).toBeTruthy();

    await userEvent.clear(field);
    await userEvent.type(field, 'web');
    await userEvent.keyboard('{Enter}');
    expect(field.value).toBe('web');
    expect(await within(wizard).findByText('Single repo, npm', {}, slow)).toBeTruthy();
    expect(within(wizard).queryByText('Not on this Mac yet.')).toBeNull();
    expect(engine.core.projects.list().some((p) => p.repoPath === join(code, 'web'))).toBe(false);
    NO_UNDEFINED();
  });

  it('lists repos from every project folder by folder, and clones where you choose', async () => {
    hosted('acme', 'web');
    const side = join(root, 'side');
    mkdirSync(join(side, 'api', '.git'), { recursive: true });
    mkdirSync(join(code, 'site', '.git'), { recursive: true });
    engine = startTestEngine({ codeHost: host() });
    engine.core.settings.set({ key: 'setup.codeFolder', value: code });
    engine.core.setup.addProjectFolder({ folder: side });
    const wizard = await open('addProject', 'Add a project');
    await userEvent.click(searchField(wizard));
    const list = await repoList();
    // Each folder is its own group, so you see where each repo is.
    expect(await within(list).findByRole('group', { name: `In ${code}` }, slow)).toBeTruthy();
    expect(within(within(list).getByRole('group', { name: `In ${side}` })).getByText('api')).toBeTruthy();
    expect(
      await within(wizard).findByText(/Repos in your 2 project folders are read where they are/, {}, slow),
    ).toBeTruthy();

    await userEvent.click(await within(list).findByRole('option', { name: /acme\/web/ }, slow));
    const card = within(wizard).getByLabelText('Clone acme/web');
    expect(within(card).getByText(`${code}/web`)).toBeTruthy();
    // Another project folder is a quick pick in Where.
    await userEvent.click(within(card).getByRole('button', { name: 'Where' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: new RegExp(side) }));
    expect(await within(card).findByText(`${side}/web`)).toBeTruthy();
    // Choose a folder… takes any folder you pick.
    const picked = join(root, 'picked');
    mkdirSync(picked);
    engine.pickOtherFolder(picked);
    await userEvent.click(within(card).getByRole('button', { name: 'Choose a folder…' }));
    expect(await within(card).findByText(`${picked}/web`)).toBeTruthy();
    await userEvent.click(within(wizard).getByRole('button', { name: 'Clone and continue' }));
    expect(await within(wizard).findByRole('heading', { name: 'Projects in web' }, slow)).toBeTruthy();
    expect(existsSync(join(picked, 'web', '.git'))).toBe(true);
    expect(existsSync(join(code, 'web'))).toBe(false);
    NO_UNDEFINED();
  });

  it('asks for a code folder right there when there is none', async () => {
    hosted('acme', 'web');
    engine = startTestEngine({ codeHost: host() });
    const wizard = await open('addProject', 'Add a project');
    await userEvent.click(searchField(wizard));
    const list = await repoList();
    await userEvent.click(await within(list).findByRole('option', { name: /acme\/web/ }, slow));
    const card = within(wizard).getByLabelText('Clone acme/web');
    expect(within(card).getByText('Not on this Mac yet.')).toBeTruthy();
    expect(within(card).getByText(/Choose your code folder first/)).toBeTruthy();
    expect(within(wizard).queryByText(/Settings › Setup and health/)).toBeNull();

    engine.pickCodeFolder(code);
    await userEvent.click(within(card).getByRole('button', { name: 'Choose a code folder…' }));
    expect(await within(card).findByText(`${code}/web`, {}, slow)).toBeTruthy();
    expect(engine.core.settings.get()['setup.codeFolder']).toBe(code);
    await userEvent.click(within(wizard).getByRole('button', { name: 'Clone and continue' }));
    expect(await within(wizard).findByRole('heading', { name: 'Projects in web' }, slow)).toBeTruthy();
    NO_UNDEFINED();
  });

  it('finds a repo by link and says why a clone failed, with the command and Choose a folder', async () => {
    engine = startTestEngine({ codeHost: host() });
    engine.core.settings.set({ key: 'setup.codeFolder', value: code });
    const wizard = await open('addProject', 'Add a project');
    await userEvent.type(searchField(wizard), 'acme/nope');
    const list = await repoList();
    expect(within(list).getByRole('group', { name: 'By link' })).toBeTruthy();
    await userEvent.click(within(list).getByRole('option', { name: /Find acme\/nope/ }));
    await within(wizard).findByLabelText('Clone acme/nope', {}, slow);
    await userEvent.click(within(wizard).getByRole('button', { name: 'Clone and continue' }));
    expect(await within(wizard).findByText('Couldn’t clone acme/nope', {}, slow)).toBeTruthy();
    // It stays on the step, and Continue tries again.
    expect(within(wizard).getByRole('heading', { name: 'Which repository?' })).toBeTruthy();
    expect(await within(wizard).findByRole('button', { name: 'Clone again' }, slow)).toBeTruthy();
    expect(within(wizard).getByText(/git clone .*nope\.git nope/)).toBeTruthy();
    expect(within(wizard).getAllByRole('button', { name: 'Choose a folder…' }).length).toBeGreaterThan(1);
    NO_UNDEFINED();
  });

  it('says how to sign in when the code host can’t list your repos', async () => {
    engine = startTestEngine({ codeHost: createFakeCodeHost() });
    const wizard = await open('addProject', 'Add a project');
    expect(
      await within(wizard).findByRole('button', { name: 'Sign in to the GitHub CLI…' }, slow),
    ).toBeTruthy();
    expect(searchField(wizard)).toBeTruthy();
  });
});

describe('Create a new project', () => {
  it('runs a starter with your answers, adds it, pushes it and applies a repo setting', async () => {
    hosted('acme', 'web');
    const codeHost = host();
    engine = startTestEngine({ codeHost, sources: { run: starterRun() } });
    engine.core.settings.set({ key: 'setup.codeFolder', value: code });
    const wizard = await open('createProject', 'Create a new project');
    const next = (name = 'Continue') => within(wizard).getAllByRole('button', { name }).at(-1)!;
    const stepNames = () =>
      within(within(wizard).getByRole('list', { name: 'Steps' }))
        .getAllByRole('button')
        .map((b) => b.textContent?.replace(/^\d+/, ''));
    // A plain picture by the title, never a control. Close is at the top, Back has no first step.
    expect(within(wizard).queryByRole('button', { name: /^\+|Add$/ })).toBeNull();
    expect(within(wizard).getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(within(wizard).queryByRole('button', { name: 'Back' })).toBeNull();

    await userEvent.click(await within(wizard).findByRole('radio', { name: /Next\.js/ }, slow));
    await userEvent.type(within(wizard).getByLabelText('Name'), 'lab');
    await userEvent.click(next());

    expect(within(wizard).getByRole('heading', { name: 'Next.js asks' })).toBeTruthy();
    // Back keeps what you entered.
    await userEvent.click(within(wizard).getByRole('button', { name: 'Back' }));
    expect((within(wizard).getByLabelText('Name') as HTMLInputElement).value).toBe('lab');
    await userEvent.click(next());
    await userEvent.click(within(wizard).getByRole('switch', { name: 'Tailwind CSS' }));
    expect(
      await within(wizard).findByText(/create-next-app@latest lab --ts --no-tailwind/, {}, slow),
    ).toBeTruthy();
    await userEvent.click(next('Create'));

    expect(await within(wizard).findByText(/Created at .*lab, a git repo on main/, {}, slow)).toBeTruthy();
    await userEvent.click(next());
    await userEvent.click(next('Add project'));
    expect(
      await within(wizard).findByRole('heading', { name: 'Connect it to Fake code host' }, slow),
    ).toBeTruthy();
    expect(engine.core.projects.list().some((p) => p.name === 'lab')).toBe(true);

    // The step has no button of its own: Continue does the option you chose, and says what it does.
    expect(within(wizard).getAllByRole('button', { name: /push…$/ })).toHaveLength(1);
    expect(stepNames()).toContain('Repo settings');

    // A repo that has commits: Continue stays on the step and says why. Continue tries again.
    await userEvent.click(within(wizard).getByRole('radio', { name: /Use an existing empty repo/ }));
    await userEvent.type(within(wizard).getByLabelText('Empty repo'), 'acme/web');
    expect(within(wizard).getByText(/Continue checks acme\/web has no commits/)).toBeTruthy();
    await userEvent.click(next('Push to repo…'));
    // Continue asks first: it pushes to a repo on the code host, named by its own name.
    const push = await screen.findByRole('dialog', { name: 'Push main to acme/web?' });
    await userEvent.click(within(push).getByRole('button', { name: 'Push to repo' }));
    expect(await within(wizard).findByRole('alert', {}, slow)).toBeTruthy();
    expect(within(wizard).getByRole('heading', { name: 'Connect it to Fake code host' })).toBeTruthy();

    await userEvent.click(within(wizard).getByRole('radio', { name: /Create a repo/ }));
    await waitFor(
      () =>
        expect(within(wizard).getByText(/Continue creates you\/lab on Fake code host, private/)).toBeTruthy(),
      slow,
    );
    expect(codeHost.calls.some((c) => c.method === 'createRepo')).toBe(false);
    // Continue asks first, naming the repo, its visibility and the branch. Cancel changes nothing.
    await userEvent.click(next('Create repo and push…'));
    let ask = await screen.findByRole('dialog', {
      name: 'Create you/lab on Fake code host, private, and push main?',
    });
    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Create you\/lab/ })).toBeNull());
    expect(codeHost.calls.some((c) => c.method === 'createRepo')).toBe(false);
    await userEvent.click(next('Create repo and push…'));
    ask = await screen.findByRole('dialog', {
      name: 'Create you/lab on Fake code host, private, and push main?',
    });
    expect(ask.textContent).toContain('Only you and the people you add can see it.');
    await userEvent.click(within(ask).getByRole('button', { name: 'Create repo and push' }));
    expect(await within(wizard).findByText(/Pushed main to/, {}, slow)).toBeTruthy();
    expect(codeHost.calls.filter((c) => c.method === 'createRepo')).toHaveLength(1);
    expect(within(wizard).getByRole('heading', { name: 'Repo settings' })).toBeTruthy();
    expect(sh(join(bare, 'you', 'lab.git'), 'log', '--format=%s', 'main')).toBe('Start from Next.js\n');

    await userEvent.click(within(wizard).getByRole('button', { name: 'Propose settings' }));
    const proposed = await within(wizard).findByLabelText('Proposed settings', {}, slow);
    await userEvent.click(within(proposed).getAllByRole('button', { name: 'Apply…' })[0]!);
    const apply = await screen.findByRole('dialog', { name: 'Change this on GitHub?' });
    await userEvent.click(within(apply).getByRole('button', { name: 'Apply' }));
    expect(await within(proposed).findByText('Applied', {}, slow)).toBeTruthy();
    expect(codeHost.calls.filter((c) => c.method === 'applyRepoChange')).toHaveLength(1);
    expect(document.body.textContent).not.toContain('undefined');
    await userEvent.click(next('Done'));
    expect(screen.queryByRole('dialog', { name: 'Create a new project' })).toBeNull();
  });

  it('offers Terminal when a starter stops, then takes the folder you finished there', async () => {
    engine = startTestEngine({ sources: { run: starterRun(true) } });
    engine.core.settings.set({ key: 'setup.codeFolder', value: code });
    const wizard = await open('createProject', 'Create a new project');
    await userEvent.type(within(wizard).getByLabelText('Search starters'), 'solid');
    await userEvent.click(await within(wizard).findByRole('radio', { name: /npm create solid/ }, slow));
    await userEvent.type(within(wizard).getByLabelText('Name'), 'lab');
    await userEvent.click(within(wizard).getByRole('button', { name: 'Continue' }));
    await userEvent.click(within(wizard).getAllByRole('button', { name: 'Create' }).at(-1)!);

    await userEvent.click(await within(wizard).findByRole('button', { name: 'Finish in Terminal' }, slow));
    expect(engine.terminals).toHaveLength(1);
    expect(within(wizard).getByText(/cd .* && npx --yes create-solid@latest lab/)).toBeTruthy();

    // Not done in Terminal yet: it says so. Then the folder is there.
    // Continue takes the folder you finished in Terminal. Back changes the answers.
    expect(within(wizard).queryByRole('button', { name: 'Change the answers' })).toBeNull();
    expect(within(wizard).getByRole('button', { name: 'Back' })).toBeTruthy();
    await userEvent.click(within(wizard).getByRole('button', { name: 'Continue' }));
    expect(await within(wizard).findByRole('alert', {}, slow)).toBeTruthy();
    mkdirSync(join(code, 'lab'));
    writeFileSync(join(code, 'lab', 'package.json'), '{"name":"lab"}');
    sh(join(code, 'lab'), 'init', '-q', '-b', 'main');
    sh(join(code, 'lab'), 'config', 'user.name', 't');
    sh(join(code, 'lab'), 'config', 'user.email', 't@t');
    await userEvent.click(within(wizard).getByRole('button', { name: 'Continue' }));
    expect(await within(wizard).findByText(/Created at .*lab/, {}, slow)).toBeTruthy();
    // Done in Terminal: the starter ran, so Back no longer goes to its answers.
    expect(within(wizard).queryByRole('button', { name: 'Back' })).toBeNull();
  });

  it('creates the project in the folder you choose in Where', async () => {
    engine = startTestEngine({ sources: { run: starterRun() } });
    engine.core.settings.set({ key: 'setup.codeFolder', value: code });
    const wizard = await open('createProject', 'Create a new project');
    await userEvent.click(await within(wizard).findByRole('radio', { name: /Next\.js/ }, slow));
    await userEvent.type(within(wizard).getByLabelText('Name'), 'lab');
    expect(await within(wizard).findByText(`Made in ${code} as lab.`)).toBeTruthy();
    expect(within(wizard).getByRole('button', { name: 'Where' }).textContent).toContain(code);
    const other = join(root, 'other');
    mkdirSync(other);
    engine.pickOtherFolder(other);
    await userEvent.click(within(wizard).getByRole('button', { name: 'Choose a folder…' }));
    expect(await within(wizard).findByText(`Made in ${other} as lab.`)).toBeTruthy();
    await userEvent.click(within(wizard).getByRole('button', { name: 'Continue' }));
    expect(within(wizard).getByText(`It runs code from npm on this Mac, in ${other}.`)).toBeTruthy();
    await userEvent.click(within(wizard).getAllByRole('button', { name: 'Create' }).at(-1)!);
    expect(await within(wizard).findByText(/Created at .*other\/lab/, {}, slow)).toBeTruthy();
    expect(existsSync(join(other, 'lab', '.git'))).toBe(true);
    expect(existsSync(join(code, 'lab'))).toBe(false);
    NO_UNDEFINED();
  });

  it('leaves Repo settings out when you choose Not now, and Continue finishes', async () => {
    engine = startTestEngine({ codeHost: host(), sources: { run: starterRun() } });
    engine.core.settings.set({ key: 'setup.codeFolder', value: code });
    const wizard = await open('createProject', 'Create a new project');
    const next = (name = 'Continue') => within(wizard).getAllByRole('button', { name }).at(-1)!;
    const steps = () => within(wizard).getByRole('list', { name: 'Steps' }).textContent;
    await userEvent.click(await within(wizard).findByRole('radio', { name: /Next\.js/ }, slow));
    await userEvent.type(within(wizard).getByLabelText('Name'), 'lab');
    await userEvent.click(next());
    await userEvent.click(next('Create'));
    await within(wizard).findByText(/Created at .*lab/, {}, slow);
    await userEvent.click(next());
    await userEvent.click(next('Add project'));
    await within(wizard).findByRole('heading', { name: 'Connect it to Fake code host' }, slow);
    expect(steps()).toContain('Repo settings');

    await userEvent.click(within(wizard).getByRole('radio', { name: /Not now/ }));
    expect(steps()).not.toContain('Repo settings');
    // Back and forth keeps the choice.
    await userEvent.click(within(wizard).getByRole('button', { name: 'Back' }));
    expect(within(wizard).getByRole('heading', { name: 'Commands' })).toBeTruthy();
    await userEvent.click(next());
    expect(
      within(wizard)
        .getByRole('radio', { name: /Not now/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
    NO_UNDEFINED();
    await userEvent.click(next('Done'));
    expect(screen.queryByRole('dialog', { name: 'Create a new project' })).toBeNull();
    expect(engine.core.projects.list().some((p) => p.name === 'lab')).toBe(true);
  });
});
