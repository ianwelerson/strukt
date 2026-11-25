import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES, type StruktBridge } from '@strukt/shared/browser';
import { createSkills } from '@strukt/skills';
import { fakeSkillsCli } from '@strukt/skills/testing';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { SkillsView } from '../src/skills/SkillsView';
import {
  SAMPLE_FOUND,
  SAMPLE_INSTALLED,
  SAMPLE_SUGGESTIONS,
  SAMPLE_UPDATES,
  useSkills,
} from '../src/skills/useSkills';
import { useUi } from '../src/store';

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'skills' },
    sidebar: { space: 'rail', work: 'expanded' },
    peek: false,
    focus: false,
    switcherOpen: false,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
  useSkills.setState({
    query: '',
    found: null,
    installed: null,
    updates: [],
    suggestions: [],
    suggested: null,
    cache: {},
    checking: false,
    suggestOn: true,
    searching: false,
    error: null,
  });
});

describe('Skills', () => {
  it('lists suggested skills inline, installed skills by scope and updates', async () => {
    render(<App />);
    const card = await screen.findByRole('region', { name: 'react-best-practices' });
    expect(within(card).getByText('vercel-labs/agent-skills')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Install react-best-practices' })).toBeTruthy();
    expect(within(card).getByText('harbor uses react')).toBeTruthy();
    const installed = screen.getByRole('region', { name: 'react-router-framework-mode' });
    expect(within(installed).getByText('Installed in harbor')).toBeTruthy();
    // No separate block of suggestions above the list.
    expect(screen.queryByRole('button', { name: 'Show skills' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Update 1 skill' })).toBeTruthy();
    expect(screen.getAllByText('Local to the repo').length).toBe(6);
    expect(screen.getByText('Update available')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Recommended for your projects' }).textContent).not.toContain(
      '·',
    );
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('asks before updating, naming each skill and where it is', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Update 1 skill' }));
    const ask = await screen.findByRole('dialog', { name: 'Update 1 skill?' });
    expect(within(ask).getByText('turborepo in harbor')).toBeTruthy();
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Update 1 skill?' })).toBeNull();
  });

  it('Install opens a menu of scopes that fits, and a pick opens the preview for that scope', async () => {
    const user = userEvent.setup();
    render(<App />);
    const card = await screen.findByRole('region', { name: 'react-email' });
    // Preview, Install and More sit in one row in the card's header, with the name.
    const head = within(card).getByRole('heading', { name: /react-email/ }).parentElement!;
    for (const name of ['Preview', 'Install react-email', 'More for react-email'])
      expect(head.contains(within(card).getByRole('button', { name }))).toBe(true);
    await user.click(within(card).getByRole('button', { name: 'Install react-email' }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((x) => x.textContent)).toEqual([
      'harbor repo.claude/skills and skills-lock.json',
      'strukt repo.claude/skills and skills-lock.json',
      'Global~/.claude/skills, every project',
    ]);
    // A ui-kit menu, not a popover with its own footer.
    expect(screen.getByRole('menu').textContent).not.toContain('npx skills add');
    await user.click(items[2]!);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Install react-email to every project?')).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('ranks a search for the stack and says why a result is suggested', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('region', { name: 'react-best-practices' });
    await user.type(screen.getByRole('searchbox', { name: 'Search skills' }), 'webapp');
    const card = await screen.findByRole('region', { name: 'webapp-testing' }, { timeout: 2000 });
    expect(screen.getByText('Results for “webapp”')).toBeTruthy();
    expect(screen.getByText('Ranked for harbor’s stack')).toBeTruthy();
    expect(within(card).getByText('harbor uses playwright')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'react-best-practices' })).toBeNull();
  });

  it('filters by Discover, Recommended, Installed and Updates', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('region', { name: 'react-best-practices' });
    const filters = screen.getByRole('radiogroup', { name: 'Filter skills' });
    for (const name of [/^Discover 6/, /^Recommended 6/, /^Installed 12/, /^Updates 1/])
      expect(within(filters).getByRole('radio', { name })).toBeTruthy();

    await user.click(within(filters).getByRole('radio', { name: /^Recommended/ }));
    const box = screen.getByRole('searchbox', { name: 'Search skills' });
    await user.type(box, 'vitest');
    expect(screen.getByRole('region', { name: 'vitest-unit-testing' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'react-best-practices' })).toBeNull();
    await user.clear(box);

    await user.click(within(filters).getByRole('radio', { name: /^Installed/ }));
    expect(screen.queryByRole('region', { name: 'react-best-practices' })).toBeNull();
    // One section per scope, a card per skill, like the other tabs.
    const harbor = screen.getByRole('region', { name: 'harbor' });
    expect(within(harbor).getByRole('heading', { name: 'harbor' })).toBeTruthy();
    const turbo = within(harbor).getByRole('region', { name: 'turborepo' });
    expect(within(turbo).getByText('Update available')).toBeTruthy();
    expect(
      within(turbo).getByText('Tasks, caching and the package graph of a Turborepo monorepo.'),
    ).toBeTruthy();
    expect(within(harbor).getByRole('button', { name: 'Update 1' })).toBeTruthy();
    // Skills written in the repo have no Remove.
    expect(
      within(within(harbor).getByRole('region', { name: 'new-component' })).queryByRole('button'),
    ).toBeNull();
    // A scope with nothing installed isn't listed.
    expect(screen.queryByRole('region', { name: 'strukt' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Remove' }).length).toBe(6);
    await user.type(box, 'turbo');
    expect(screen.getAllByRole('button', { name: 'Remove' }).length).toBe(1);
    expect(screen.queryByRole('region', { name: 'strukt' })).toBeNull();
    await user.clear(box);
    await user.type(box, 'nothing-like-this');
    expect(screen.getByText('No installed skills match “nothing-like-this”.')).toBeTruthy();
    await user.clear(box);

    await user.click(within(filters).getByRole('radio', { name: /^Updates/ }));
    expect(screen.getByRole('button', { name: 'Update 1' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(document.body.textContent).not.toContain('undefined');
  });
});

describe('Skills suggestions (sample data)', () => {
  it('say why and where from, hide one per project and turn them off', async () => {
    const user = userEvent.setup();
    render(<App />);
    const vitest = await screen.findByRole('region', { name: 'vitest-unit-testing' });
    expect(within(vitest).getByText('harbor uses vitest')).toBeTruthy();
    expect(within(vitest).getByText('vitest.config.ts')).toBeTruthy();
    expect(within(vitest).getByRole('button', { name: 'Preview' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show 1 dismissed' })).toBeTruthy();
    expect(screen.queryByText('strukt uses typescript')).toBeNull();
    // The reason line holds no buttons: dismissing lives in the card's More menu.
    expect(within(vitest).queryByRole('button', { name: /Hide in/ })).toBeNull();
    await user.click(within(vitest).getByRole('button', { name: 'More for vitest-unit-testing' }));
    const item = await screen.findByRole('menuitem', { name: /Not for harbor/ });
    expect(item.textContent).toContain('Stop recommending vitest skills in harbor');
    await user.click(item);
    expect(screen.queryByRole('region', { name: 'vitest-unit-testing' })).toBeNull();
    expect(screen.queryByText('harbor uses vitest')).toBeNull();
    // It says what happened, with Undo.
    const notice = screen.getByRole('status');
    expect(notice.textContent).toContain('vitest skills won’t be recommended in harbor.');
    await user.click(within(notice).getByRole('button', { name: 'Undo' }));
    expect(await screen.findByRole('region', { name: 'vitest-unit-testing' })).toBeTruthy();
    await user.click(
      within(screen.getByRole('region', { name: 'vitest-unit-testing' })).getByRole('button', {
        name: 'More for vitest-unit-testing',
      }),
    );
    await user.click(await screen.findByRole('menuitem', { name: /Not for harbor/ }));
    // Other suggestions stay.
    expect(screen.getByRole('region', { name: 'react-best-practices' })).toBeTruthy();
    // The section's header opens the dismissed list.
    await user.click(screen.getByRole('button', { name: '2 dismissed' }));
    const hidden = screen.getByRole('region', { name: 'Dismissed recommendations' });
    expect(within(hidden).getByText('harbor uses vitest')).toBeTruthy();
    expect(within(hidden).getByRole('button', { name: 'Hide dismissed' })).toBeTruthy();
    await user.click(within(hidden).getAllByRole('button', { name: 'Recommend again' })[0]!);
    expect(await screen.findByRole('region', { name: 'vitest-unit-testing' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(screen.getByText('Recommendations are off')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'react-best-practices' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByRole('region', { name: 'react-best-practices' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('says which copy of a shared name runs', async () => {
    render(<App />);
    expect(await screen.findByText('Overrides Global')).toBeTruthy();
    expect(screen.getByText('harbor runs its own')).toBeTruthy();
  });

  it('says which agents get the skills, and which skill goes to fewer', async () => {
    render(<App />);
    await screen.findByText('Overrides Global');
    expect(screen.getByText('~/.claude/skills, for Claude')).toBeTruthy();
    const skill = (name: string, agents: string[]) => ({
      name,
      description: '',
      path: '',
      source: null,
      local: false,
      agents,
    });
    act(() =>
      useSkills.setState({
        installed: [
          {
            scope: 'global',
            label: 'Global',
            where: '~/.claude/skills',
            skills: [skill('find-skills', ['Claude', 'Kiro']), skill('old-skill', ['Claude'])],
          },
        ],
      }),
    );
    expect(await screen.findByText('~/.claude/skills, for Claude and Kiro')).toBeTruthy();
    expect(screen.getByText('Only Claude').getAttribute('title')).toBe('Agents that get it: Claude');
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('says what to try when nothing matches', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('region', { name: 'react-best-practices' });
    const box = screen.getByRole('searchbox', { name: 'Search skills' });
    await user.type(box, 'reactt');
    expect(
      await screen.findByText(
        'No skills match “reactt”. Check the spelling or try a shorter word.',
        {},
        { timeout: 2000 },
      ),
    ).toBeTruthy();
  });
});

describe('Skills loading', () => {
  afterEach(() => {
    delete window.strukt;
    useWorkspace.setState({ source: 'sample' });
  });

  it('shows skeletons while suggestions, the installed list and a search load', async () => {
    const waiting: { path: string; input: unknown; done: (v: unknown) => void }[] = [];
    const query = (p: string, input?: unknown) =>
      new Promise((done) => {
        if (p === 'settings.get') return done({});
        waiting.push({ path: p, input, done });
      });
    window.strukt = { query, write: query } as unknown as StruktBridge;
    useWorkspace.setState({ source: 'engine' });
    const user = userEvent.setup();
    render(<SkillsView />);
    expect(screen.getByRole('status', { name: 'Loading recommendations' })).toBeTruthy();
    expect(screen.getAllByRole('status', { name: 'Loading installed skills' }).length).toBeGreaterThan(0);
    // The counts wait for the data.
    expect(screen.getByRole('radio', { name: 'Installed' })).toBeTruthy();

    const answer = (p: string, v: unknown) => {
      for (const w of waiting.filter((x) => x.path === p)) w.done(v);
    };
    answer('skills.installed', SAMPLE_INSTALLED);
    answer('skills.suggestions', SAMPLE_SUGGESTIONS);
    await waitFor(() =>
      expect(screen.queryByRole('status', { name: 'Loading installed skills' })).toBeNull(),
    );
    expect(screen.getByRole('status', { name: 'Loading recommendations' })).toBeTruthy();
    await waitFor(() => expect(waiting.some((w) => w.path === 'skills.find')).toBe(true));
    answer('skills.find', SAMPLE_FOUND);
    expect(await screen.findByRole('region', { name: 'react-best-practices' })).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Loading recommendations' })).toBeNull();

    await user.click(screen.getByRole('radio', { name: /^Updates/ }));
    expect(screen.getByRole('status', { name: 'Checking for updates' })).toBeTruthy();
    answer('skills.updates', SAMPLE_UPDATES);
    expect(await screen.findByRole('button', { name: 'Update 1' })).toBeTruthy();

    await user.click(screen.getByRole('radio', { name: /^Discover/ }));
    await user.type(screen.getByRole('searchbox', { name: 'Search skills' }), 'email');
    expect(await screen.findByRole('status', { name: 'Searching skills' }, { timeout: 2000 })).toBeTruthy();
    // Waits for the search to go out, then answers it.
    await waitFor(
      () =>
        expect(waiting.some((w) => (w.input as { query?: string } | undefined)?.query === 'email')).toBe(
          true,
        ),
      { timeout: 2000 },
    );
    answer('skills.find', [SAMPLE_FOUND[3]]);
    expect(await screen.findByRole('region', { name: 'react-email' })).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Searching skills' })).toBeNull();
    expect(document.body.textContent).not.toContain('undefined');
  });
});

describe('Skills with the engine', () => {
  const dirs: string[] = [];
  afterEach(() => {
    delete window.strukt;
    useWorkspace.setState({ source: 'sample' });
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('a suggestion opens its preview and installs in the scope you pick, Global or the repo', async () => {
    const temp = (p: string) => {
      const d = mkdtempSync(path.join(tmpdir(), p));
      dirs.push(d);
      return d;
    };
    const home = temp('ui-skills-home-');
    const harbor = temp('ui-skills-harbor-');
    writeFileSync(path.join(harbor, 'package.json'), JSON.stringify({ dependencies: { react: '19' } }));
    let settings: Record<string, unknown> = { 'skills.suggest': true, 'skills.hiddenSuggestions': {} };
    const skills = createSkills({
      run: fakeSkillsCli({ home }),
      home,
      repos: () => [{ id: 'prj_harbor', name: 'harbor', root: harbor }],
      suggestionPrefs: () => ({
        on: settings['skills.suggest'] as boolean,
        hidden: settings['skills.hiddenSuggestions'] as Record<string, string[]>,
      }),
      setHidden: (hidden) => (settings = { ...settings, 'skills.hiddenSuggestions': hidden }),
    });
    const calls: { path: string; input: unknown }[] = [];
    const route = async (p: string, input: unknown): Promise<unknown> => {
      calls.push({ path: p, input });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const i = input as any;
      switch (p) {
        case 'skills.installed':
          return skills.installed();
        case 'skills.suggestions':
          return skills.suggestions(i);
        case 'skills.updates':
          return skills.updates();
        case 'skills.find':
          return skills.find(i);
        case 'skills.preview':
          return skills.preview(i);
        case 'skills.install':
          return skills.install(i);
        case 'skills.hideSuggestion':
          return skills.hideSuggestion(i);
        case 'settings.get':
          return settings;
        case 'settings.set':
          settings = { ...settings, [i.key]: i.value };
          return null;
        default:
          throw new Error(`not routed: ${p}`);
      }
    };
    window.strukt = { query: route, write: route } as unknown as StruktBridge;
    useWorkspace.setState({ source: 'engine' });
    const user = userEvent.setup();
    render(<SkillsView />);
    const card = await screen.findByRole('region', { name: 'react-best-practices' });
    expect(within(card).getByText('harbor uses react')).toBeTruthy();
    expect(within(card).getByText('package.json')).toBeTruthy();
    // Suggestions search with the project, so results rank for its stack.
    expect(calls.find((c) => c.path === 'skills.find')?.input).toEqual({
      query: 'react',
      projectId: 'prj_harbor',
    });
    // Nothing installed on its own.
    expect(calls.some((c) => c.path === 'skills.install')).toBe(false);

    await user.click(within(card).getByRole('button', { name: 'Preview' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByLabelText('SKILL.md')).toBeTruthy();
    await user.click(within(dialog).getByRole('radio', { name: /^Global/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Install react-best-practices' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.path === 'skills.install')?.input).toMatchObject({
      scope: 'global',
      confirmed: true,
    });
    expect(existsSync(path.join(home, '.claude/skills/react-best-practices/SKILL.md'))).toBe(true);
    expect(existsSync(path.join(harbor, '.claude/skills/react-best-practices'))).toBe(false);

    // The same skill into the repo too: then the repo's copy is the one that runs there.
    const email = await screen.findByRole('region', { name: 'react-email' });
    await user.click(within(email).getByRole('button', { name: 'Preview' }));
    const d2 = await screen.findByRole('dialog');
    await within(d2).findByLabelText('SKILL.md');
    expect((within(d2).getByRole('radio', { name: /harbor repo/ }) as HTMLInputElement).checked).toBe(true);
    await user.click(within(d2).getByRole('button', { name: 'Install react-email' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(existsSync(path.join(harbor, '.claude/skills/react-email/SKILL.md'))).toBe(true);

    await user.click(
      within(await screen.findByRole('region', { name: 'react-best-practices' })).getByRole('button', {
        name: 'More for react-best-practices',
      }),
    );
    await user.click(await screen.findByRole('menuitem', { name: /Not for harbor/ }));
    // Hidden in harbor only.
    await waitFor(() => expect(settings['skills.hiddenSuggestions']).toEqual({ prj_harbor: ['react'] }));
    expect(calls.find((c) => c.path === 'skills.hideSuggestion')?.input).toEqual({
      query: 'react',
      projectId: 'prj_harbor',
      hidden: true,
    });
    await user.click(await screen.findByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(settings['skills.suggest']).toBe(false));
    expect(await screen.findByText('Recommendations are off')).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });
});
