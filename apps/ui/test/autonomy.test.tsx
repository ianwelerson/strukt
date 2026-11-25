import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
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
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-uia-')));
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

describe.runIf(process.platform === 'darwin')('approvals (ADR 0058)', () => {
  it("New space starts with the project's level and confirms Don't ask before picking it", async () => {
    engine!.core.settings.set({
      key: 'spaces.autonomy',
      value: 'light',
      scope: { scope: 'project', id: projectId },
    });
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => useUi.getState().openDialog({ kind: 'newSpace', projectId }));
    const dialog = await screen.findByRole('dialog', { name: 'New space' });
    const group = within(dialog).getByRole('radiogroup', { name: 'Approvals' });
    await waitFor(() =>
      expect(within(group).getByRole('radio', { name: 'Ask often' }).getAttribute('aria-checked')).toBe(
        'true',
      ),
    );
    await userEvent.click(within(group).getByRole('radio', { name: 'Don’t ask' }));
    const warn = await screen.findByRole('dialog', { name: 'Let the agent run without asking?' });
    expect(warn.textContent).toContain('sandbox');
    expect(warn.textContent).not.toContain('undefined');
    await userEvent.click(within(warn).getByRole('button', { name: 'Cancel' }));
    expect(within(group).getByRole('radio', { name: 'Don’t ask' }).getAttribute('aria-checked')).toBe(
      'false',
    );
    await userEvent.click(within(group).getByRole('radio', { name: 'Don’t ask' }));
    await userEvent.click(
      within(await screen.findByRole('dialog', { name: 'Let the agent run without asking?' })).getByRole(
        'button',
        { name: 'Use Don’t ask' },
      ),
    );
    expect(within(group).getByRole('radio', { name: 'Don’t ask' }).getAttribute('aria-checked')).toBe('true');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Run it all');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Blank' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create and open' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New space' })).toBeNull(), slow);
    const spaceId = (useUi.getState().route as { space: string }).space;
    expect(engine!.core.spaces.get(spaceId).autonomy).toBe('full');
    await engine!.core.spaces.settled(spaceId);
  });

  it("the space's composer shows its level and changes it, recorded in Activity", async () => {
    const space = engine!.core.spaces.create({ projectId, title: 'Toggle', branch: 'toggle', base: 'main' });
    engine!.core.spaces.setMode({ spaceId: space.id, mode: 'ai' });
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
    act(() => useUi.getState().go({ space: space.id }));
    const chip = await screen.findByRole('button', { name: 'Approvals: Ask for risky' }, slow);
    expect(chip.closest('[data-testid="composer-bar"]')).toBeTruthy();
    await userEvent.click(chip);
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /Ask often/ }));
    await waitFor(() => expect(engine!.core.spaces.get(space.id).autonomy).toBe('light'));
    expect(await screen.findByRole('button', { name: 'Approvals: Ask often' })).toBeTruthy();
    const events = engine!.core.events.list({ types: ['space.autonomy_changed'] });
    expect(events[0]?.data).toMatchObject({ from: 'medium', to: 'light' });
  });
});
