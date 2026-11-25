import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
let repo: string;
const slow = { timeout: 4000 };

function put(rel: string, content: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), content);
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
  repo = join(realpathSync(mkdtempSync(join(tmpdir(), 'strukt-uip-'))), 'harbor');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'init'], {
    cwd: repo,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    },
  });
  for (const b of ['staging', 'release/1']) execFileSync('git', ['branch', b], { cwd: repo });
  put('pnpm-workspace.yaml', "packages:\n  - 'apps/*'\n");
  put('package.json', JSON.stringify({ name: 'harbor', scripts: { dev: 'turbo dev' } }));
  for (const app of ['web', 'api', 'docs'])
    put(`apps/${app}/package.json`, JSON.stringify({ name: `@harbor/${app}`, scripts: { dev: 'vite' } }));
  put('apps/web/public/favicon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
  rmSync(dirname(repo), { recursive: true, force: true });
});

const nav = () => screen.getByRole('navigation', { name: 'Main' });

describe('Add a project', () => {
  it('picks a repo, keeps some apps, edits a command and adds them', async () => {
    engine = startTestEngine();
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    // Add a project lives in Settings › Setup and health and the switcher, not the sidebar.
    expect(within(nav()).queryByRole('button', { name: 'Add a project' })).toBeNull();
    act(() => useUi.getState().openDialog({ kind: 'addProject' }));
    const wizard = await screen.findByRole('dialog', { name: 'Add a project' });
    const next = () => within(wizard).getByRole('button', { name: 'Continue' });
    expect(next().hasAttribute('disabled')).toBe(true);

    engine.pickRepo(repo);
    await userEvent.click(within(wizard).getByRole('button', { name: 'Choose a folder…' }));
    expect(await within(wizard).findByText(repo)).toBeTruthy();
    expect(within(wizard).getByText('Monorepo, pnpm')).toBeTruthy();
    await userEvent.click(next());

    expect(within(wizard).getByRole('heading', { name: 'Projects in harbor' })).toBeTruthy();
    expect(within(wizard).getByText('no favicon, letter A')).toBeTruthy();
    expect(within(wizard).getByText('icon apps/web/public/favicon.svg')).toBeTruthy();
    await userEvent.click(within(wizard).getByRole('checkbox', { name: 'Add apps/docs' }));
    const name = within(wizard).getByRole('textbox', { name: 'Name for apps/web' });
    await userEvent.clear(name);
    await userEvent.type(name, 'site');
    await userEvent.click(next());

    const run = within(wizard).getByRole('textbox', { name: 'run command for site' });
    expect((run as HTMLInputElement).value).toBe('pnpm --filter @harbor/web dev');
    await userEvent.clear(run);
    await userEvent.type(run, 'pnpm dev:web');
    await userEvent.click(next());

    expect(within(wizard).getByRole('heading', { name: 'Environments' })).toBeTruthy();
    expect(within(wizard).getByRole('switch', { name: 'Staging' }).getAttribute('aria-checked')).toBe('true');
    expect(within(wizard).getByRole('switch', { name: 'release/1' }).getAttribute('aria-checked')).toBe(
      'false',
    );
    await userEvent.click(next());

    expect(
      within(wizard).getByText(/3 projects will be added from harbor, each with a Main environment/),
    ).toBeTruthy();
    await userEvent.click(within(wizard).getByRole('button', { name: 'Add 3 projects' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a project' })).toBeNull(), slow);

    const added = engine.core.projects.list().filter((p) => p.repoPath === repo);
    expect(added.map((p) => p.name).sort()).toEqual(['api', 'harbor', 'site']);
    expect(added.find((p) => p.name === 'site')!.commands.run).toBe('pnpm dev:web');
    const site = added.find((p) => p.name === 'site')!;
    expect(engine.core.environments.list({ projectId: site.id }).map((e) => e.name)).toEqual([
      'Main',
      'Staging',
    ]);
    expect(within(nav()).getByText('site')).toBeTruthy();
    // The favicon arrives as an image; api keeps its letter.
    await waitFor(
      () =>
        expect(useWorkspace.getState().projects.find((p) => p.name === 'site')?.iconUrl).toMatch(
          /^data:image\/svg\+xml;base64,/,
        ),
      slow,
    );
  });

  it('searches the repos in your code folder, reads the one you pick, with Choose a folder beside it', async () => {
    engine = startTestEngine();
    engine.core.settings.set({ key: 'setup.codeFolder', value: dirname(repo) });
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => useUi.getState().openDialog({ kind: 'addProject' }));
    const wizard = await screen.findByRole('dialog', { name: 'Add a project' });
    const field = within(wizard).getByRole('combobox', { name: /^Search your repos/ });
    await userEvent.click(field);
    const list = await screen.findByRole('listbox', { name: /^Search your repos/ }, slow);
    await waitFor(() => expect(within(list).getByRole('option', { name: /harbor/ })).toBeTruthy(), slow);
    await userEvent.click(within(list).getByRole('option', { name: /harbor/ }));
    // Picking closes the list and fills the field. A repo on this Mac is read where it is.
    expect(screen.queryByRole('listbox')).toBeNull();
    expect((field as HTMLInputElement).value).toBe('harbor');
    expect(await within(wizard).findByText('Monorepo, pnpm', {}, slow)).toBeTruthy();
    expect(within(wizard).queryByText(/Not on this Mac/)).toBeNull();
    expect(within(wizard).getByRole('button', { name: 'Continue' }).hasAttribute('disabled')).toBe(false);
    // Choose a folder… is there for a repo elsewhere.
    expect(within(wizard).getByRole('button', { name: 'Choose a folder…' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('marks projects that are already added and cancels without changing anything', async () => {
    engine = startTestEngine();
    await engine.core.projects.add({ repoPath: repo, projects: [{ appPath: 'apps/api', name: 'api' }] });
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => useUi.getState().openDialog({ kind: 'addProject' }));
    const wizard = await screen.findByRole('dialog', { name: 'Add a project' });
    engine.pickRepo(repo);
    await userEvent.click(within(wizard).getByRole('button', { name: 'Choose a folder…' }));
    await within(wizard).findByText(repo);
    await userEvent.click(within(wizard).getByRole('button', { name: 'Continue' }));
    expect(within(wizard).getByText('Already a project')).toBeTruthy();
    expect(within(wizard).getByRole('checkbox', { name: 'Add apps/api' }).hasAttribute('disabled')).toBe(
      true,
    );
    await userEvent.click(within(wizard).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Add a project' })).toBeNull();
    expect(engine.core.projects.list().filter((p) => p.repoPath === repo)).toHaveLength(1);
  });

  it("shows what the engine takes from the repo's .strukt/ and a folder it left out", async () => {
    put('pnpm-workspace.yaml', "packages:\n  - 'apps/*'\n  - 'packages/*'\n");
    put('packages/ui/package.json', JSON.stringify({ name: '@harbor/ui', scripts: { build: 'tsc' } }));
    put(
      '.strukt/project.json',
      JSON.stringify({
        project: { name: 'Harbor HQ', environments: [{ name: 'Develop', baseBranch: 'develop' }] },
      }),
    );
    execFileSync('git', ['branch', 'develop'], { cwd: repo });
    engine = startTestEngine();
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => useUi.getState().openDialog({ kind: 'addProject' }));
    const wizard = await screen.findByRole('dialog', { name: 'Add a project' });
    engine.pickRepo(repo);
    await userEvent.click(within(wizard).getByRole('button', { name: 'Choose a folder…' }));
    await within(wizard).findByText(repo);
    await userEvent.click(within(wizard).getByRole('button', { name: 'Continue' }));
    const name = within(wizard).getByRole('textbox', { name: 'Name for whole repo' }) as HTMLInputElement;
    expect(name.value).toBe('Harbor HQ');
    expect(within(wizard).getByText(/^Left out: No dev, start or serve script/)).toBeTruthy();
    expect(
      (within(wizard).getByRole('checkbox', { name: 'Add packages/ui' }) as HTMLInputElement).checked,
    ).toBe(false);
    await userEvent.click(within(wizard).getByRole('button', { name: 'Continue' }));
    await userEvent.click(within(wizard).getByRole('button', { name: 'Continue' }));
    expect(within(wizard).getByRole('switch', { name: 'Develop' }).getAttribute('aria-checked')).toBe('true');
    expect(within(wizard).getByRole('switch', { name: 'Staging' }).getAttribute('aria-checked')).toBe(
      'false',
    );
    await userEvent.click(within(wizard).getByRole('button', { name: 'Continue' }));
    await userEvent.click(within(wizard).getByRole('button', { name: /^Add 4 projects$/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a project' })).toBeNull(), slow);
    const whole = engine.core.projects.list().find((p) => p.repoPath === repo && p.appPath === '.')!;
    expect(whole.name).toBe('Harbor HQ');
    expect(
      engine.core.environments
        .list({ projectId: whole.id })
        .map((e) => `${e.name} on ${e.baseBranch}`)
        .sort(),
    ).toEqual(['Develop on develop', 'Main on main']);
    expect(engine.core.projects.list().some((p) => p.appPath === 'packages/ui')).toBe(false);
  });
});
