import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { parseMarkdown } from '../src/help/markdown';
import { BUNDLED_CHANGELOG, changelogSections, notesFor } from '../src/settings/WhatsNew';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'advanced',
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

const CHANGELOG = `# Changelog

Intro.

## Unreleased

- Next

## 0.5.0 (2026-11-01)

- **Help** in the app

## v0.4.0

- Older
`;

describe("What's new: the notes", () => {
  it('reads each version of a changelog', () => {
    expect(changelogSections(CHANGELOG).map((s) => s.version)).toEqual(['Unreleased', '0.5.0', '0.4.0']);
  });

  it('picks the running version, its release for a pre-release, else Unreleased', () => {
    expect(notesFor('0.5.0', CHANGELOG)).toBe('- **Help** in the app');
    expect(notesFor('0.5.0-test.3', CHANGELOG)).toBe('- **Help** in the app');
    expect(notesFor('v0.4.0', CHANGELOG)).toBe('- Older');
    expect(notesFor('0.0.0-test.12', CHANGELOG)).toBe('- Next');
    expect(notesFor('1.0.0', '# Changelog')).toBeNull();
  });

  it('bundles the repo’s CHANGELOG into the renderer', () => {
    expect(BUNDLED_CHANGELOG).toMatch(/^# Changelog/);
    expect(changelogSections(BUNDLED_CHANGELOG).length).toBeGreaterThan(0);
  });

  it('keeps the bundled notes to what the dialog draws', () => {
    for (const { version, body } of changelogSections(BUNDLED_CHANGELOG)) {
      const blocks = parseMarkdown(body);
      expect(blocks.length, version).toBeGreaterThan(0);
      for (const b of blocks) {
        // Version sections are `## `; anything inside starts at `### ` so it stays in its section.
        if (b.kind === 'heading') expect(b.level, `${version}: ${b.text}`).toBeGreaterThanOrEqual(3);
        expect(['heading', 'para', 'list'], version).toContain(b.kind);
      }
      // HTML is never rendered; it would show as text.
      expect(body, version).not.toMatch(/<[a-z/][^>]*>/i);
    }
  });
});

describe("What's new: the dialog", () => {
  it('opens by itself once after an update, with the update’s notes', async () => {
    engine = startTestEngine();
    engine.whatsNew.show = true;
    engine.whatsNew.version = '0.5.0';
    engine.whatsNew.notes = '## Fixed\n\n- Tabs no longer lag';
    render(<App />);
    const dialog = await screen.findByRole('dialog', { name: "What's new in Strukt 0.5.0" });
    expect(within(dialog).getByText('From the release notes of this update.')).toBeTruthy();
    expect(within(dialog).getByRole('heading', { name: 'Fixed' })).toBeTruthy();
    expect(within(dialog).getByText('Tabs no longer lag')).toBeTruthy();
    expect(dialog.textContent).not.toContain('undefined');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(engine.whatsNew.show).toBe(false);
  });

  it('opens from Settings › Advanced › Updates with the bundled notes in a test build', async () => {
    engine = startTestEngine();
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: "What's new" }, { timeout: 4000 }));
    const dialog = await screen.findByRole('dialog', { name: "What's new in Strukt 0.4.0" });
    expect(within(dialog).getByText('From the notes bundled with this version.')).toBeTruthy();
    const expected = notesFor('0.4.0');
    if (expected) expect(within(dialog).getByRole('article', { name: 'Release notes' })).toBeTruthy();
    else expect(within(dialog).getByText('This version came without release notes.')).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('lets first-run setup open on a fresh Mac, even when a record says an update ran', async () => {
    // Uninstalling can leave the window's own folder behind with an older version in it: the
    // next launch looks like an update while the engine's data is new. Setup must still come first.
    engine = startTestEngine();
    // A fresh Mac: setup never finished and no projects yet (the test engine has a sample one).
    const api = window.strukt!;
    const query = api.query.bind(api);
    api.query = (async (path: string, input?: unknown) =>
      path === 'setup.state'
        ? { ...(await query('setup.state')), done: false, projects: 0 }
        : query(path as never, input as never)) as typeof api.query;
    engine.whatsNew.show = true;
    engine.whatsNew.version = '0.5.0';
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Welcome to Strukt' }, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: "What's new in Strukt 0.5.0" })).toBeNull();
    expect(useUi.getState().dialog?.kind).toBe('setup');
  });

  it('waits behind first-run setup instead of covering it', async () => {
    engine = startTestEngine();
    engine.whatsNew.show = true;
    useUi.setState({ dialog: { kind: 'setup' } });
    render(<App />);
    await waitFor(() => expect(engine!.whatsNew.show).toBe(false));
    expect(useUi.getState().dialog?.kind).toBe('setup');
  });
});
