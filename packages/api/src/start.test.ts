import { describe, expect, it } from 'vitest';
import { daemonEnv } from './start';

const HELPER = '/Applications/Strukt.app/Contents/Frameworks/Strukt Engine.app/Contents/MacOS/Strukt Engine';
const APP = '/Applications/Strukt.app/Contents/MacOS/Strukt';
const base = { PATH: '/usr/bin', NODE_OPTIONS: '--require /x.cjs', ELECTRON_RUN_AS_NODE: '1' };

describe("the daemon's environment", () => {
  it('runs the engine helper as plain Node, kept from NODE_OPTIONS (ADR 0024)', () => {
    const env = daemonEnv(HELPER, '/h', { execPath: HELPER, electron: false }, base);
    expect(env).toEqual({ PATH: '/usr/bin', STRUKT_HOME: '/h' });
  });

  it('runs the app binary as Node in a build without the helper', () => {
    const env = daemonEnv(APP, '/h', { execPath: APP, electron: true }, { PATH: '/usr/bin' });
    expect(env).toEqual({ PATH: '/usr/bin', STRUKT_HOME: '/h', ELECTRON_RUN_AS_NODE: '1' });
  });

  it('never tells plain Node it is Electron', () => {
    const env = daemonEnv('/usr/local/bin/node', '/h', { execPath: '/usr/local/bin/node' }, base);
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(env.STRUKT_HOME).toBe('/h');
  });
});
