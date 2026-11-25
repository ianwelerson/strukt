import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  DEFAULT_FEATURES,
  DEFAULT_PR_DESCRIPTION_PROMPT,
  DEFAULT_REVIEW_PROMPT,
} from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

const slow = { timeout: 4000 };
let engine: TestEngine | undefined;

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'review',
    settingsProject: null,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

const section = async (name: string) =>
  userEvent.click(
    within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name }),
  );

describe('prompts you can change (R3-10, R3-99f)', () => {
  it('Code Review starts from the built-in review prompt, saves yours and resets after a confirm', async () => {
    engine = startTestEngine();
    render(<App />);
    const box = (await screen.findByRole(
      'textbox',
      { name: 'What a review looks for' },
      slow,
    )) as HTMLTextAreaElement;
    expect(box.value).toBe(DEFAULT_REVIEW_PROMPT);
    expect(screen.queryByRole('button', { name: 'Reset to default' })).toBeNull();
    // Leaving it as it is saves nothing: empty stays the built-in prompt.
    await userEvent.click(box);
    await userEvent.tab();
    expect(engine.core.settings.get()['review.prompt']).toBe('');

    await userEvent.type(box, '\n\nCheck **accessibility** too.');
    await userEvent.tab();
    await waitFor(() =>
      expect(engine!.core.settings.get()['review.prompt']).toBe(
        `${DEFAULT_REVIEW_PROMPT}\n\nCheck **accessibility** too.`,
      ),
    );
    // Preview draws it as Markdown.
    await userEvent.click(
      within(screen.getByRole('radiogroup', { name: 'Edit or preview What a review looks for' })).getByRole(
        'radio',
        { name: 'Preview' },
      ),
    );
    const preview = screen.getByRole('region', { name: 'Preview of What a review looks for' });
    expect(within(preview).getByText('accessibility').tagName).toBe('STRONG');
    expect(document.body.textContent).not.toContain('undefined');

    await userEvent.click(await screen.findByRole('button', { name: 'Reset to default' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reset to default' }));
    await waitFor(() => expect(engine!.core.settings.get()['review.prompt']).toBe(''));
  });

  it('Pull requests starts from the built-in PR description prompt', async () => {
    engine = startTestEngine();
    render(<App />);
    await section('Pull requests');
    const box = (await screen.findByRole(
      'textbox',
      { name: 'How the description is written' },
      slow,
    )) as HTMLTextAreaElement;
    expect(box.value).toBe(DEFAULT_PR_DESCRIPTION_PROMPT);
    await userEvent.clear(box);
    await userEvent.type(box, 'Write for the design team.');
    await userEvent.tab();
    await waitFor(() =>
      expect(engine!.core.settings.get()['prs.descriptionPrompt']).toBe('Write for the design team.'),
    );
    // Numbers are steppers with their unit.
    expect(screen.getByRole('spinbutton', { name: 'Allowed difference' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('Prompts edit in the prompt editor', async () => {
    engine = startTestEngine();
    render(<App />);
    await section('Prompts');
    expect(await screen.findByRole('radiogroup', { name: 'Edit or preview Every space' }, slow)).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });
});

describe('Settings › About (A3)', () => {
  it('is the last section: version, who made Strukt, the site, What’s new, license and notices', async () => {
    engine = startTestEngine();
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    const names = within(nav)
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(names.at(-1)).toBe('About');
    await section('About');
    const link = await screen.findByRole('link', { name: 'Ian Welerson' }, slow);
    expect(link.getAttribute('href')).toBe('https://ianwelerson.com');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.closest('div')?.textContent).toContain('Created by Ian Welerson');
    expect(await screen.findByText(`Version ${engine.updates.status.current}`, undefined, slow)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open strukt.app' })).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: "What's new" }));
    await waitFor(() =>
      expect(useUi.getState().dialog).toMatchObject({ kind: 'whatsNew', version: '0.4.0' }),
    );
    useUi.setState({ dialog: null });

    await userEvent.click(await screen.findByRole('button', { name: 'Show the license' }, slow));
    const license = await screen.findByRole('dialog', { name: 'License' }, slow);
    expect(license.textContent).toContain('MIT License');
    await userEvent.click(within(license).getByRole('button', { name: 'Close' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Show the notices' }, slow));
    const notices = await screen.findByRole('dialog', { name: 'Third-party notices' }, slow);
    expect(within(notices).getAllByRole('table').length).toBeGreaterThan(0);
    expect(notices.textContent).toContain('better-sqlite3');
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('is gone from Advanced', async () => {
    engine = startTestEngine();
    render(<App />);
    await section('Advanced');
    await screen.findByRole('button', { name: 'Restart the engine' }, slow);
    expect(screen.queryByRole('link', { name: 'Ian Welerson' })).toBeNull();
  });
});
