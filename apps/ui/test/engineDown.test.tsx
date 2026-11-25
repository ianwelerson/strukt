import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EngineStatus, StruktBridge } from '@strukt/shared/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';

afterEach(() => {
  delete (window as { strukt?: StruktBridge }).strukt;
  useWorkspace.setState({ engine: 'connecting', source: 'none', projects: [], spaces: [], needsYou: {} });
});

/** The app's bridge with no engine answering, until `come()`. */
function noEngine() {
  const listeners = new Set<(s: EngineStatus) => void>();
  let status: EngineStatus = 'offline';
  const retryEngine = vi.fn(async () => status);
  const bridge = {
    platform: 'darwin',
    engineStatus: async () => status,
    onEngineStatus: (fn: (s: EngineStatus) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    engineProblem: async () => ({
      error: 'The daemon stopped right after starting (exit code 1).',
      log: '/Users/you/Library/Application Support/strukt/logs/daemon.log',
    }),
    retryEngine,
    onEngineEvent: () => () => {},
    onCommand: () => () => {},
    onNavigate: () => () => {},
    launchRoute: async () => null,
    setBadge: vi.fn(),
    whatsNew: async () => ({ version: '1', notes: null, show: false }),
    query: vi.fn(async (path: string) =>
      path === 'projects.list' || path === 'spaces.list'
        ? []
        : path === 'codeReview.list'
          ? { items: [] }
          : null,
    ),
    write: vi.fn(async () => null),
  } as unknown as StruktBridge;
  (window as { strukt?: StruktBridge }).strukt = bridge;
  return {
    retryEngine,
    come() {
      status = 'connected';
      for (const fn of listeners) fn('connected');
    },
  };
}

describe('Engine not running', () => {
  it('shows what went wrong and the log instead of any sample data, with Retry', async () => {
    const engine = noEngine();
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Engine not running' })).toBeTruthy();
    expect(await screen.findByText(/exit code 1/)).toBeTruthy();
    expect(screen.getByText(/strukt\/logs\/daemon\.log/)).toBeTruthy();
    // None of the browser preview's sample spaces or projects.
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    expect(useWorkspace.getState().spaces).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(engine.retryEngine).toHaveBeenCalled();
  });

  it('fills in by itself once the engine answers', async () => {
    const engine = noEngine();
    render(<App />);
    await screen.findByRole('heading', { name: 'Engine not running' });
    await act(async () => engine.come());
    expect(await screen.findByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Engine not running' })).toBeNull();
  });
});
