import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeApiFromEnv, FAKE_API_HOST } from './fakeApi';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("the soak's fake API", () => {
  it('is off unless both the fake agent and the fake API are asked for', () => {
    expect(fakeApiFromEnv({}, '/tmp/x')).toBeUndefined();
    expect(fakeApiFromEnv({ STRUKT_FAKE_API: '1' }, '/tmp/x')).toBeUndefined();
    expect(fakeApiFromEnv({ STRUKT_FAKE_AGENT: '1' }, '/tmp/x')).toBeUndefined();
  });

  it('answers builds, and 503 while the down file exists', async () => {
    const home = mkdtempSync(join(tmpdir(), 'strukt-fake-api-'));
    dirs.push(home);
    const deps = fakeApiFromEnv({ STRUKT_FAKE_AGENT: '1', STRUKT_FAKE_API: '1' }, home)!;
    expect(await deps.resolve!(FAKE_API_HOST)).toEqual([{ address: '93.184.216.34', family: 4 }]);
    const call = () =>
      deps.send!({
        url: new URL(`https://${FAKE_API_HOST}/v1/builds`),
        pinned: { address: '93.184.216.34', family: 4 },
        method: 'GET',
        headers: {},
        signal: new AbortController().signal,
      });
    expect((await call()).status).toBe(200);
    writeFileSync(join(home, 'fake-api-down'), '');
    expect((await call()).status).toBe(503);
  });
});
