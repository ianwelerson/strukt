/**
 * A fake HTTP API for the soak and other runs on the fake agent: with `STRUKT_FAKE_AGENT=1` and
 * `STRUKT_FAKE_API=1`, API sources on `api.soak.test` are answered in memory, behind the real
 * outbound guard. Nothing opens a socket. While `<data>/fake-api-down` exists it answers 503, so a
 * run can make the API fail and come back. Without both variables the engine uses the real network.
 */
import { fakeApi, fakeResolver } from '@strukt/provider-mcp/testing';
import type { ApiDeps } from '@strukt/provider-mcp';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const FAKE_API_HOST = 'api.soak.test';

export function fakeApiFromEnv(env: NodeJS.ProcessEnv, home: string): ApiDeps | undefined {
  if (env.STRUKT_FAKE_AGENT !== '1' || env.STRUKT_FAKE_API !== '1') return undefined;
  let n = 0;
  const api = fakeApi({
    [`${FAKE_API_HOST}/v1/builds`]: () => {
      if (existsSync(join(home, 'fake-api-down'))) return { status: 503, body: 'Service Unavailable' };
      n++;
      return {
        body: {
          builds: Array.from({ length: 20 }, (_, i) => ({
            title: `Build ${n * 20 + i}`,
            state: i % 7 === 0 ? 'failed' : i % 5 === 0 ? 'running' : 'passed',
            minutes: (i % 9) + 1,
          })),
        },
      };
    },
  });
  // A public address the guard lets through; the fake sender never connects to it.
  return { resolve: fakeResolver({ [FAKE_API_HOST]: '93.184.216.34' }), send: api.send };
}
