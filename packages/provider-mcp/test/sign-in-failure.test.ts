import { StruktError } from '@strukt/shared';
import { describe, expect, it } from 'vitest';
import { signInFailure } from '../src/oauth';

describe('a failed MCP sign-in', () => {
  it('says why in plain words and offers a header token instead', () => {
    const e = signInFailure(
      'Linear',
      new Error('Incompatible auth server: does not support dynamic client registration'),
    );
    expect(e).toBeInstanceOf(StruktError);
    expect(e.message).toBe(
      "Linear doesn’t let apps register for a sign-in. If Linear gives you an API key or token, add it as an Authorization header in this server's settings instead.",
    );
    expect(signInFailure('Linear', new Error('HTTP 404: Not Found')).message).toMatch(
      /^Linear’s sign-in page wasn’t found\./,
    );
    expect(signInFailure('Linear', new TypeError('fetch failed')).message).toMatch(/^Couldn’t reach Linear/);
  });

  it('keeps a decline or a timeout as it is: those are yours to retry', () => {
    const declined = new StruktError('UNAUTHORIZED', 'You declined the Linear sign-in.');
    expect(signInFailure('Linear', declined)).toBe(declined);
  });
});
