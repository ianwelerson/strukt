import { serverState } from '@strukt/shared/browser';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerStatus } from '../src/mcp/ServerStatus';

const original = window.strukt;
afterEach(() => {
  window.strukt = original;
});

const base = {
  id: 'resend',
  displayName: 'Resend',
  transport: 'stdio' as const,
  enabled: true,
  env: [{ name: 'RESEND_API_KEY', secret: true }],
};

describe('a server state, the same everywhere', () => {
  it('opens the install in Terminal and checks again by itself when Strukt is back in front', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const write = vi.fn(async () => ({}));
    const openTerminal = vi.fn(async () => {});
    window.strukt = { write, openTerminal } as unknown as typeof window.strukt;
    const changed = vi.fn();
    const state = serverState({
      ...base,
      status: 'failed',
      error: "uvx isn't installed on this Mac. It comes with uv. Install uv, then check the server again.",
    });
    render(<ServerStatus state={state} handlers={{ onChanged: changed }} />);
    expect(screen.getByText('Needs uv')).toBeTruthy();
    expect(screen.getByText(/uvx isn't installed on this Mac/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Install uv…' }));
    expect(openTerminal).toHaveBeenCalledWith('uv-install');
    expect(screen.getByText('Checks again when you come back to Strukt')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(400);
    });
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(write).toHaveBeenCalledWith('mcp.check', { id: 'resend' }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
    vi.useRealTimers();
  });

  it('asks for a missing key with one line on why, and saves it to the Keychain', async () => {
    const write = vi.fn(async () => ({}));
    window.strukt = { write } as unknown as typeof window.strukt;
    const state = serverState({
      ...base,
      status: 'needs_auth',
      error: "Resend needs RESEND_API_KEY before it starts. Add it in the server's settings.",
    });
    render(<ServerStatus state={state} />);
    expect(
      screen.getByText(
        'The Resend server needs your Resend API key to reach your account. It stays in your Keychain.',
      ),
    ).toBeTruthy();
    expect(screen.getByText(/isn't a project variable/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText('RESEND_API_KEY'), 're_123');
    await userEvent.click(screen.getByRole('button', { name: 'Save to Keychain and check' }));
    expect(write).toHaveBeenCalledWith('mcp.setSecret', {
      id: 'resend',
      name: 'RESEND_API_KEY',
      value: 're_123',
    });
  });

  it('never shows "Not answering" without its reason and Check again', () => {
    window.strukt = { write: vi.fn() } as unknown as typeof window.strukt;
    render(<ServerStatus state={serverState({ ...base, status: 'failed', error: null })} />);
    expect(screen.getByText('Not answering')).toBeTruthy();
    expect(screen.getByText("Resend didn't answer when Strukt started it.")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
  });
});
