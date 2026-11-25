import { describe, expect, it } from 'vitest';
import { DOWNLOADS_OPEN, hasRelease, latestUrl, releaseIsOut } from '../../apps/site/src/downloads';

describe("the site's download buttons", () => {
  it('link the Worker address that always gives the newest build', () => {
    expect(latestUrl('arm64')).toBe('https://downloads.strukt.app/latest?mac=arm64');
    expect(latestUrl('x64')).toBe('https://downloads.strukt.app/latest?mac=x64');
  });

  it('stay closed until the owner opens downloads, and never ask the Worker meanwhile', async () => {
    expect(DOWNLOADS_OPEN).toBe(false);
    let asked = 0;
    const counting = (async () => {
      asked++;
      return { ok: true, json: async () => ({ alpha: { version: '0.9.0-alpha.8' } }) };
    }) as unknown as typeof fetch;
    expect(await releaseIsOut(counting)).toBe(false);
    expect(asked).toBe(0);
  });

  it('open once downloads are open and the Worker lists a release on any channel', async () => {
    expect(hasRelease({ alpha: { version: '0.9.0-alpha.7' }, stable: null })).toBe(true);
    expect(hasRelease({ alpha: null, stable: null })).toBe(false);
    expect(hasRelease('nope')).toBe(false);
    const answer = (body: unknown, ok = true) =>
      (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
    expect(await releaseIsOut(answer({ stable: { version: '1.0.0' } }), 5000, true)).toBe(true);
    expect(await releaseIsOut(answer({ stable: { version: '1.0.0' } }, false), 5000, true)).toBe(false);
    const down = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    expect(await releaseIsOut(down, 5000, true)).toBe(false);
  });
});
