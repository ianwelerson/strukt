import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

const slow = { timeout: 4000 };
let engine: TestEngine | undefined;
const dirs: string[] = [];

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'setup',
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmp(prefix: string) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

describe('first-run setup', () => {
  it('walks every step: folder, requirements, key, features, MCP servers, editor, project', async () => {
    const code = tmp('strukt-code-');
    const web = join(code, 'web');
    mkdirSync(web, { recursive: true });
    writeFileSync(join(web, 'package.json'), '{"name":"web"}');
    const g = (...args: string[]) =>
      execFileSync('git', ['-C', web, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args]);
    g('init', '-q', '-b', 'main');
    g('add', '.');
    g('commit', '-qm', 'init');
    const conf = tmp('strukt-mcp-');
    writeFileSync(
      join(conf, 'claude.json'),
      JSON.stringify({
        mcpServers: {
          figma: { command: 'npx', args: ['-y', 'figma-mcp'], env: { FIGMA_TOKEN: 'secret-1' } },
        },
      }),
    );
    engine = startTestEngine({
      mcpImportFiles: [
        { source: 'claude-code', label: 'Claude Code', path: join(conf, 'claude.json'), field: 'mcpServers' },
      ],
    });
    engine.pickCodeFolder(code);
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Run setup again' }, slow));
    const wizard = await screen.findByRole('dialog', { name: 'Set up Strukt' });
    const next = (name = 'Continue') => userEvent.click(within(wizard).getByRole('button', { name }));
    expect(within(wizard).getByRole('heading', { name: 'Welcome to Strukt' })).toBeTruthy();
    await next('Get started');

    // How you build: Developer stays chosen, so every step below still shows.
    expect(
      within(wizard)
        .getByRole('radio', { name: /Developer/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
    await next();

    // Code folder: the picker, then the repos in it.
    await userEvent.click(within(wizard).getByRole('button', { name: /^Choose/ }));
    expect(await within(wizard).findByText('Found 1 repo')).toBeTruthy();
    await next();

    expect(await within(wizard).findByText('git 2.47', {}, slow)).toBeTruthy();
    // The step's title stays above the part that scrolls.
    expect(within(wizard).getByRole('heading', { name: 'Requirements' })).toBeTruthy();
    expect(within(wizard).getByRole('button', { name: 'Check again' })).toBeTruthy();
    expect(within(wizard).getByText('Screen Recording')).toBeTruthy();
    await next();

    // AI provider: Continue checks the key. A wrong one is refused and setup stays here.
    const key = within(wizard).getByLabelText('Anthropic API key');
    await userEvent.type(key, 'sk-ant-api03-thisoneisbadxxxxxx');
    await next();
    expect(await within(wizard).findByText('Anthropic says this key is not valid.')).toBeTruthy();
    expect(within(wizard).getByRole('heading', { name: 'AI provider' })).toBeTruthy();
    await userEvent.clear(key);
    await userEvent.type(key, 'sk-ant-api03-goodkeyxxxxxxxxxxx');
    await next();
    expect(await within(wizard).findByRole('heading', { name: 'What do you want to use?' })).toBeTruthy();
    // Back again: the saved choice shows as in use.
    await userEvent.click(within(wizard).getByRole('button', { name: 'Back' }));
    expect(await within(wizard).findByText('In use')).toBeTruthy();
    await next();

    // Features: turning one on here is the same switch as Settings › Features.
    await userEvent.click(within(wizard).getByRole('switch', { name: 'Time sheet' }));
    expect(useUi.getState().features.time).toBe(true);
    await next();
    expect(await within(wizard).findByRole('heading', { name: 'Connections' })).toBeTruthy();
    await next();

    // MCP servers: the exact command first, no secret value on screen, added on Continue.
    expect(await within(wizard).findByText('npx -y figma-mcp')).toBeTruthy();
    expect(within(wizard).getByText(/Keys FIGMA_TOKEN go to your Keychain/)).toBeTruthy();
    expect(wizard.textContent).not.toContain('secret-1');
    await next('Add 1 and continue');
    expect(await within(wizard).findByRole('heading', { name: 'Editor' }, slow)).toBeTruthy();
    // Added: going back shows it checked and marked.
    await userEvent.click(within(wizard).getByRole('button', { name: 'Back' }));
    expect(await within(wizard).findByText('Added')).toBeTruthy();
    await next();
    await next();

    // Command line: its own step.
    expect(within(wizard).getByRole('heading', { name: 'Command line' })).toBeTruthy();
    await next();

    // First project: Add a project opens over setup with the repo already read; its close control comes back.
    await userEvent.click(within(wizard).getByRole('button', { name: 'Set up…' }));
    const add = await screen.findByRole('dialog', { name: 'Add a project' }, slow);
    expect(within(add).getByRole('heading', { name: 'Projects in web' })).toBeTruthy();
    await userEvent.click(within(add).getByRole('button', { name: 'Back to setup' }));
    const back = await screen.findByRole('dialog', { name: 'Set up Strukt' });
    expect(within(back).getByRole('heading', { name: 'Add your first project' })).toBeTruthy();
    expect(engine.core.setup.state().done).toBe(false);
  });
});
