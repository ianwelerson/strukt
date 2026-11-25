import { decodeNotifyArg } from '@strukt/shared';
import { describe, expect, it } from 'vitest';
import { appBinary, createMacNotifications, OSASCRIPT, type NotifyRunner } from './notifications';

function fakeRunner() {
  const calls: { command: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const run: NotifyRunner = async (command, args, env) => void calls.push({ command, args, env });
  return { run, calls };
}

const APP = '/Applications/Strukt.app/Contents/MacOS/Strukt';

describe('macOS notifications from the daemon (ADR 0018)', () => {
  it('stays quiet while the app is connected, so only one of them notifies', async () => {
    const { run, calls } = fakeRunner();
    let connected = true;
    const p = createMacNotifications({ appConnected: () => connected, run, app: APP, platform: 'darwin' });
    await p.notify({ title: 'Something needs you' });
    expect(calls).toEqual([]);
    connected = false;
    await p.notify({ title: 'Something needs you' });
    expect(calls).toHaveLength(1);
  });

  it('posts through the app binary as an app, not as Node, so it is Strukt’s and opens Strukt', async () => {
    const { run, calls } = fakeRunner();
    const p = createMacNotifications({
      appConnected: () => false,
      run,
      app: APP,
      platform: 'darwin',
      env: { ELECTRON_RUN_AS_NODE: '1', STRUKT_HOME: '/h' },
    });
    await p.notify({ title: '2 things need you', body: 'Fix login, Pricing', route: 'inbox' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.command).toBe(APP);
    expect(calls[0]!.env).toEqual({ STRUKT_HOME: '/h' });
    expect(decodeNotifyArg(calls[0]!.args)).toEqual({
      title: '2 things need you',
      body: 'Fix login, Pricing',
      route: 'inbox',
    });
  });

  it('falls back to osascript with the words as arguments, never inside the script', async () => {
    const { run, calls } = fakeRunner();
    const p = createMacNotifications({ appConnected: () => false, run, platform: 'darwin' });
    const title = '"; do shell script "touch /tmp/x';
    await p.notify({ title, body: 'b' });
    await p.notify({ title: 'Only a title' });
    expect(calls.map((c) => [c.command, ...c.args])).toEqual([
      ['osascript', '-e', OSASCRIPT, title, 'b'],
      ['osascript', '-e', OSASCRIPT, 'Only a title'],
    ]);
    expect(OSASCRIPT).not.toContain(title);
  });

  it('does nothing off macOS', async () => {
    const { run, calls } = fakeRunner();
    await createMacNotifications({ appConnected: () => false, run, platform: 'linux' }).notify({
      title: 't',
    });
    expect(calls).toEqual([]);
  });

  it('knows when the daemon runs as a packaged app binary', () => {
    expect(appBinary(APP, { electron: '45.2.3' } as never)).toBe(APP);
    expect(appBinary(APP, {} as never)).toBeUndefined();
    expect(appBinary('/usr/local/bin/node', { electron: '45.2.3' } as never)).toBeUndefined();
    // Run by the engine helper (ADR 0024), it posts through the app the helper sits in.
    const helper =
      '/Applications/Strukt.app/Contents/Frameworks/Strukt Engine.app/Contents/MacOS/Strukt Engine';
    expect(appBinary(helper, {} as never)).toBe(APP);
    expect(appBinary('/tmp/Strukt Engine.app/Contents/MacOS/Strukt Engine', {} as never)).toBeUndefined();
  });
});
