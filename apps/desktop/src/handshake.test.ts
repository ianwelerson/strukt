import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  handshakeQuestion,
  readAppBuild,
  reconcileEngine,
  type DaemonHealth,
  type HandshakeDeps,
} from './handshake';

const app = { version: '0.5.0', build: 'aaaaaaaaaaaa' };
const old = { version: '0.4.0', build: 'bbbbbbbbbbbb' };

/** A daemon that becomes this app's build when restarted. */
function harness(start: DaemonHealth | null, over: Partial<HandshakeDeps> = {}) {
  let daemon = start;
  const calls = { restarts: 0, asks: 0, waits: 0, log: [] as string[] };
  const deps: HandshakeDeps = {
    app,
    health: async () => daemon,
    restart: async () => {
      calls.restarts++;
      daemon = { ...app, activeWork: false };
      return 'connected';
    },
    canRestart: true,
    ask: async () => {
      calls.asks++;
      return 'when-idle';
    },
    log: (m) => calls.log.push(m),
    wait: async () => {
      calls.waits++;
      // The work finishes after two checks.
      if (calls.waits === 2 && daemon) daemon = { ...daemon, activeWork: false };
    },
    ...over,
  };
  return { deps, calls, set: (d: DaemonHealth | null) => (daemon = d) };
}

describe('the version handshake', () => {
  it('leaves a daemon of the same build, or one run from the sources, alone', async () => {
    const same = harness({ ...app, activeWork: true });
    expect(await reconcileEngine(same.deps)).toBe('same');
    const dev = harness({ version: '0.0.0', activeWork: false });
    expect(await reconcileEngine(dev.deps)).toBe('same');
    expect(same.calls.restarts + dev.calls.restarts).toBe(0);
    expect(await reconcileEngine(harness(null).deps)).toBe('offline');
  });

  it('restarts an idle daemon of another build at once, without asking', async () => {
    const h = harness({ ...old, activeWork: false });
    expect(await reconcileEngine(h.deps)).toBe('restarted');
    expect(h.calls).toMatchObject({ restarts: 1, asks: 0 });
    expect(h.calls.log[0]).toMatch(/runs 0\.4\.0 \(bbbbbbbbbbbb\); this app is 0\.5\.0 \(aaaaaaaaaaaa\)/);
  });

  it('asks first when work runs, and restarts now when you say so', async () => {
    const h = harness({ ...old, activeWork: true }, { ask: async () => 'now' });
    expect(await reconcileEngine(h.deps)).toBe('restarted');
    expect(h.calls.restarts).toBe(1);
  });

  it('otherwise waits for the work to finish, then restarts', async () => {
    const h = harness({ ...old, activeWork: true });
    expect(await reconcileEngine(h.deps)).toBe('restarted');
    expect(h.calls).toMatchObject({ asks: 1, waits: 2, restarts: 1 });
  });

  it('stops waiting when the app quits', async () => {
    const h = harness({ ...old, activeWork: true }, { cancelled: () => true });
    expect(await reconcileEngine(h.deps)).toBe('waiting');
    expect(h.calls.restarts).toBe(0);
  });

  it("doesn't loop when a restart brings back another build, or when it can't restart", async () => {
    const stuck = harness({ ...old, activeWork: false }, { restart: async () => 'connected' as const });
    expect(await reconcileEngine(stuck.deps)).toBe('mismatch');
    const connectOnly = harness({ ...old, activeWork: false }, { canRestart: false });
    expect(await reconcileEngine(connectOnly.deps)).toBe('mismatch');
    expect(connectOnly.calls.restarts).toBe(0);
    const failed = harness({ ...old, activeWork: false }, { restart: async () => 'offline' as const });
    expect(await reconcileEngine(failed.deps)).toBe('offline');
  });

  it('asks in plain words, with waiting as the default', () => {
    const q = handshakeQuestion(app, { ...old, activeWork: true }, 'older');
    expect(q.message).toBe('The engine is an older version of Strukt');
    expect(q.detail).toContain('Strukt 0.5.0 (aaaaaaaaaaaa) is open');
    expect(q.buttons[q.defaultId]).toBe('Restart when work is done');
    expect(q.buttons[q.cancelId]).toBe('Restart when work is done');
  });
});

describe("the app's build", () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'strukt-build-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reads the packaged runtime, and treats a development run as dev with no updates', () => {
    const file = path.join(dir, 'package.json');
    writeFileSync(
      file,
      JSON.stringify({
        version: '0.5.0',
        build: 'aaaaaaaaaaaa',
        strukt: { signed: true, updateUrl: 'https://downloads.strukt.app' },
      }),
    );
    expect(readAppBuild(file, '9.9.9')).toEqual({
      version: '0.5.0',
      build: 'aaaaaaaaaaaa',
      signed: true,
      testFeed: false,
      updateUrl: 'https://downloads.strukt.app',
    });
    for (const updateUrl of [
      'http://downloads.strukt.app',
      'https://x.app/path',
      'none',
      'http://127.0.0.1:8123',
    ]) {
      writeFileSync(file, JSON.stringify({ version: '0.5.0', build: 'aaaaaaaaaaaa', strukt: { updateUrl } }));
      expect(readAppBuild(file, '9.9.9')).toMatchObject({ signed: false, updateUrl: null });
    }
    expect(readAppBuild(undefined, '0.0.0')).toEqual({
      version: '0.0.0',
      build: 'dev',
      signed: false,
      testFeed: false,
      updateUrl: null,
    });
  });

  it('takes a local test feed only in an unsigned build packaged for it', () => {
    const file = path.join(dir, 'package.json');
    const write = (strukt: object) =>
      writeFileSync(file, JSON.stringify({ version: '0.5.0', build: 'aaaaaaaaaaaa', strukt }));
    write({ signed: false, testFeed: true, updateUrl: 'http://127.0.0.1:8123' });
    expect(readAppBuild(file, '9.9.9')).toMatchObject({ testFeed: true, updateUrl: 'http://127.0.0.1:8123' });
    write({ signed: true, testFeed: true, updateUrl: 'http://127.0.0.1:8123' });
    expect(readAppBuild(file, '9.9.9')).toMatchObject({ testFeed: false, updateUrl: null });
    write({ signed: false, testFeed: true, updateUrl: 'http://localhost:8123' });
    expect(readAppBuild(file, '9.9.9')).toMatchObject({ updateUrl: null });
    expect(readAppBuild(path.join(dir, 'missing.json'), '1.0.0').build).toBe('dev');
  });
});
