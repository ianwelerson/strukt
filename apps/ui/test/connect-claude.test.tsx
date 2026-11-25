import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectClaudeRow, useClaudeConnection } from '../src/setup/ConnectClaude';

function Harness() {
  const conn = useClaudeConnection();
  return <ConnectClaudeRow conn={conn} />;
}

function engine(states: unknown[]) {
  let i = 0;
  const write = vi.fn(async () => ({}));
  const openTerminal = vi.fn(async () => {});
  (window as { strukt?: unknown }).strukt = {
    query: vi.fn(async () => states[Math.min(i++, states.length - 1)]),
    write,
    openTerminal,
  };
  return Object.assign(write, { openTerminal });
}

afterEach(() => {
  delete (window as { strukt?: unknown }).strukt;
});

describe('Connect Claude row', () => {
  it('offers to connect, then says to approve in the browser with a link to the page', async () => {
    const write = engine([
      { connected: false, status: 'idle' },
      { connected: false, status: 'waiting', url: 'https://claude.ai/oauth/authorize?x=1' },
    ]);
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: 'Connect Claude…' }));
    expect(write).toHaveBeenCalledWith('setup.connectClaude', {});
    expect(await screen.findByText(/Approve in your browser/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open the sign-in page' }).getAttribute('href')).toContain(
      'oauth',
    );
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });

  it('takes a code even before the prompt is spotted', async () => {
    const write = engine([{ connected: false, status: 'waiting', url: null }]);
    render(<Harness />);
    await userEvent.type(await screen.findByRole('textbox', { name: 'Code from your browser' }), 'abcd');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(write).toHaveBeenCalledWith('setup.claudeConnectCode', { code: 'abcd' }));
  });

  it('falls back to Terminal: stops the sign-in, opens it there and saves the pasted token', async () => {
    const write = engine([
      { connected: false, status: 'failed', error: 'The sign-in ended before a token came back. Try again.' },
      { connected: true, status: 'done' },
    ]);
    render(<Harness />);
    await userEvent.click(await screen.findByRole('button', { name: 'Finish in Terminal' }));
    expect(write.openTerminal).toHaveBeenCalledWith('claude-setup-token');
    const field = await screen.findByLabelText('Token from Terminal');
    await userEvent.type(field, 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('setup.saveClaudeToken', {
        token: 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz',
      }),
    );
    expect(await screen.findByText(/Connected\. Each space signs in/)).toBeTruthy();
  });

  it('takes the code when the browser shows one', async () => {
    const write = engine([{ connected: false, status: 'needs_code', url: null }]);
    render(<Harness />);
    await userEvent.type(await screen.findByRole('textbox', { name: 'Code from your browser' }), 'abc#123');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(write).toHaveBeenCalledWith('setup.claudeConnectCode', { code: 'abc#123' }));
  });

  it('says it is connected, or why it failed with Try again', async () => {
    engine([{ connected: true, status: 'idle' }]);
    const { unmount } = render(<Harness />);
    expect(await screen.findByText(/Connected\. Each space signs in/)).toBeTruthy();
    unmount();
    engine([
      {
        connected: false,
        status: 'failed',
        error: 'This needs a Claude subscription. Use an API key instead.',
      },
    ]);
    render(<Harness />);
    expect(await screen.findByText(/needs a Claude subscription/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
