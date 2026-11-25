import { describe, expect, it } from 'vitest';
import { sessionOrSkip, sharesParentSession } from './cdp';

const shared = new Error(
  "browserContext.newCDPSession: This frame does not have a separate CDP session, it is a part of the parent frame's session",
);

describe('a soak sample of a frame without its own CDP session', () => {
  it('is skipped, not counted as an error', async () => {
    expect(sharesParentSession(shared)).toBe(true);
    await expect(
      sessionOrSkip(async () => {
        throw shared;
      }),
    ).resolves.toBeNull();
  });

  it('still opens a session when there is one, and other errors still throw', async () => {
    await expect(sessionOrSkip(async () => 'session')).resolves.toBe('session');
    await expect(
      sessionOrSkip(async () => {
        throw new Error('Target closed');
      }),
    ).rejects.toThrow('Target closed');
  });
});
