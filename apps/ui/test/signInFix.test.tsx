import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { needsSignIn } from '../src/ai/SignInFix';
import { TimelineView } from '../src/ai/Timeline';
import type { Entry } from '../src/ai/types';

const error = (seq: number, text: string, data: Record<string, unknown> = {}): Entry => ({
  seq,
  chapterId: 'c1',
  turnId: null,
  kind: 'error',
  text,
  data,
  at: 0,
});

afterEach(() => {
  delete (window as { strukt?: unknown }).strukt;
});

describe('the sign-in fix under a chat error', () => {
  it('keys on the error code, and reads the text only for entries saved without one', () => {
    expect(needsSignIn(error(1, 'Something went wrong', { code: 'auth' }))).toBe(true);
    expect(needsSignIn(error(1, 'Old CLI', { code: 'cli_version' }))).toBe(true);
    // A code wins over text that happens to look like a sign-in problem.
    expect(needsSignIn(error(1, 'Not logged in to the tracker', { code: 'server' }))).toBe(false);
    expect(needsSignIn(error(1, 'Not logged in · Please run /login'))).toBe(true);
    expect(needsSignIn(error(1, 'The model call failed: overloaded.'))).toBe(false);
    expect(needsSignIn({ ...error(1, 'x', { code: 'auth' }), kind: 'system' })).toBe(false);
  });

  it('shows the fix under the latest error when its code says sign-in', async () => {
    (window as { strukt?: unknown }).strukt = {
      query: vi.fn(async () => ({ 'ai.claudeAuth': 'api_key' })),
    };
    render(
      <TimelineView entries={[error(1, 'Claude said no.', { code: 'auth' })]} live={null} agent="Claude" />,
    );
    expect(await screen.findByRole('button', { name: 'Check the API key' })).toBeTruthy();
  });

  it('offers no API-key fix for a CLI version problem', async () => {
    const query = vi.fn(async () => ({ 'ai.claudeAuth': 'api_key' }));
    (window as { strukt?: unknown }).strukt = { query };
    render(
      <TimelineView entries={[error(1, 'Old CLI', { code: 'cli_version' })]} live={null} agent="Claude" />,
    );
    await vi.waitFor(() => expect(query).toHaveBeenCalled());
    await Promise.resolve();
    expect(screen.queryByRole('button', { name: 'Check the API key' })).toBeNull();
  });
});
