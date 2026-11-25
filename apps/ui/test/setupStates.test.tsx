/**
 * First-run setup's states when the engine can't answer (review against the mock): a check that
 * fails says why instead of spinning, and the wizard opens with focus on itself, not on a step.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES, type StruktBridge } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Onboarding } from '../src/setup/Onboarding';
import { useUi } from '../src/store';

const failing = {
  query: async (path: string) => {
    if (path === 'setup.state') return { done: false, projects: 0 };
    throw new Error(`Error: The engine is not running (${path}).`);
  },
  write: async () => {
    throw new Error('The engine is not running.');
  },
  permissions: async () => ({ screen: 'unknown' }),
  cliLink: async () => ({ state: 'unavailable', path: '~/.local/bin/strukt', target: null, onPath: true }),
} as unknown as StruktBridge;

beforeEach(() => {
  useUi.setState({ dialog: { kind: 'setup' }, features: { ...DEFAULT_FEATURES } });
});
afterEach(() => {
  delete (window as { strukt?: StruktBridge }).strukt;
});

const next = async (name = 'Continue') =>
  userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));

describe('first-run setup states', () => {
  it('opens with focus on the wizard, not on the first step', () => {
    render(<Onboarding />);
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
    expect(screen.getByRole('heading', { name: 'Welcome to Strukt' })).toBeTruthy();
  });

  it('says why the requirements and MCP servers could not be checked, without a spinner', async () => {
    (window as { strukt?: StruktBridge }).strukt = failing;
    render(<Onboarding />);
    await next('Get started');
    await next(); // How you build
    await next();
    await waitFor(() =>
      expect(
        screen.getByText("Couldn't check this Mac: The engine is not running (setup.requirements)."),
      ).toBeTruthy(),
    );
    expect(screen.queryByText('Checking…')).toBeNull();
    await next(); // AI provider
    await next(); // Features
    await next(); // Connections
    await next(); // MCP servers
    await waitFor(() =>
      expect(screen.getByText(/The engine is not running \(mcp\.importScan\)/)).toBeTruthy(),
    );
    expect(screen.queryByText('Looking…')).toBeNull();
  });

  it('puts Back on the left, Continue on the right and Finish later at the top', async () => {
    render(<Onboarding />);
    const wizard = screen.getByRole('dialog');
    // The first step has no Back.
    expect(within(wizard).queryByRole('button', { name: 'Back' })).toBeNull();
    await next('Get started');
    await next(); // How you build
    const buttons = within(wizard)
      .getAllByRole('button')
      .map((b) => b.textContent || b.getAttribute('aria-label'));
    expect(buttons.at(-2)).toBe('Back');
    expect(buttons.at(-1)).toBe('Continue');
    expect(within(wizard).getByRole('button', { name: 'Finish later' })).toBeTruthy();
  });

  it('leaves Connections out when no feature you kept uses one', () => {
    useUi.setState({ features: { ...DEFAULT_FEATURES, work: false, reviews: false } });
    render(<Onboarding />);
    const steps = screen.getByRole('list', { name: 'Steps' }).textContent;
    expect(steps).not.toContain('Connections');
    expect(steps).toContain('MCP servers');
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('says to open the app when there is no engine at all', async () => {
    render(<Onboarding />);
    await next('Get started');
    await next(); // How you build
    await next();
    expect(screen.getByText('Open the Strukt app to check this Mac.')).toBeTruthy();
    expect(screen.queryByText('Checking…')).toBeNull();
  });
});
