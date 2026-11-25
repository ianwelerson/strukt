import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bundledArchive, currentArch } from '../src/install';
import { patchServer, SERVER_PATCHES, TERMINAL_GRACE_MS } from '../src/serverPatches';

const roots: string[] = [];
const newRoot = () => {
  const root = mkdtempSync(join(tmpdir(), 'strukt-server-patch-'));
  roots.push(root);
  return root;
};
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const endSession = SERVER_PATCHES.find((p) => p.name === 'end-session-watches')!;
const terminalGrace = SERVER_PATCHES.find((p) => p.name === 'terminal-grace')!;

/** The terminal host's env as the server builds it, with its reconnect constants as `this`. */
function terminalHostEnv(code: string, constants: { graceTime: number; shortGraceTime: number }) {
  const make = new Function(`return {${code}};`) as () => Record<string, number>;
  return make.call({ _reconnectConstants: constants });
}

/** The channel's session emitter options as the patched code builds them, on a stand-in channel. */
function sessionEnd(code: string, channel: object, sessionId: string, dispose: (d: unknown) => void) {
  // The swapped text is the body of an object literal in the server: evaluate it with the names
  // it uses in scope (`gn` disposes, `n` is the session id) and the channel as `this`, which
  // its arrow functions capture.
  const make = new Function('gn', 'n', `return {${code}};`) as (
    gn: (d: unknown) => void,
    n: string,
  ) => { onDidRemoveLastListener: () => void };
  const options = make.call(channel, dispose, sessionId);
  return () => options.onDidRemoveLastListener();
}

describe('editor server patches', () => {
  it("drops an ended session's watch requests and stops its watches", () => {
    const disposed: string[] = [];
    const stopped: string[] = [];
    const watcher = {
      name: 'watcher-a',
      fileWatcher: {
        nonRecursiveWatcher: {
          watcher: {
            stop: () => {
              stopped.push('stopped');
              return Promise.resolve();
            },
          },
        },
      },
    };
    const channel = {
      sessionToWatcher: new Map<string, unknown>([
        ['a', watcher],
        ['b', { name: 'watcher-b' }],
      ]),
      watchRequests: new Map<string, { name: string }>([
        ['a1', { name: 'a1' }],
        ['a2', { name: 'a2' }],
        ['b1', { name: 'b1' }],
      ]),
    };
    const dispose = (d: unknown) => {
      const name = (d as { name?: string } | undefined)?.name;
      if (name) disposed.push(name);
    };
    sessionEnd(endSession.replace, channel, 'a', dispose)();
    expect(disposed).toEqual(['a1', 'a2', 'watcher-a']);
    expect([...channel.watchRequests.keys()]).toEqual(['b1']);
    expect([...channel.sessionToWatcher.keys()]).toEqual(['b']);
    expect(stopped).toEqual(['stopped']);

    // Before the patch the server kept the session's requests (and with them the session).
    const before = {
      sessionToWatcher: new Map<string, unknown>([['a', watcher]]),
      watchRequests: new Map([['a1', { name: 'a1' }]]),
    };
    sessionEnd(endSession.find, before, 'a', () => {})();
    expect([...before.watchRequests.keys()]).toEqual(['a1']);
  });

  it('ends a session without a watcher quietly', () => {
    const channel = { sessionToWatcher: new Map(), watchRequests: new Map([['x1', {}]]) };
    expect(() => sessionEnd(endSession.replace, channel, 'a', () => {})()).not.toThrow();
    expect(channel.watchRequests.size).toBe(1);
  });

  it("keeps a sleeping editor's terminals for 8 hours, never less than the server's grace", () => {
    const short = { graceTime: 30_000, shortGraceTime: 30_000 };
    expect(terminalHostEnv(terminalGrace.replace, short)).toEqual({
      VSCODE_RECONNECT_GRACE_TIME: TERMINAL_GRACE_MS,
      VSCODE_RECONNECT_SHORT_GRACE_TIME: TERMINAL_GRACE_MS,
    });
    const long = { graceTime: 10 * TERMINAL_GRACE_MS, shortGraceTime: 300_000 };
    expect(terminalHostEnv(terminalGrace.replace, long).VSCODE_RECONNECT_GRACE_TIME).toBe(
      10 * TERMINAL_GRACE_MS,
    );
    // Before the patch the terminals went with the extension host, after 30 s.
    expect(terminalHostEnv(terminalGrace.find, short).VSCODE_RECONNECT_GRACE_TIME).toBe(30_000);
  });

  it('applies once, and reports a build without the text', () => {
    const dir = newRoot();
    mkdirSync(join(dir, 'out'));
    const file = join(dir, 'out', 'server-main.js');
    const all = SERVER_PATCHES.map((p) => p.name);
    writeFileSync(file, `var a={${endSession.find}};var b={env:{${terminalGrace.find}}};`);
    expect(patchServer(dir)).toEqual({ applied: all, missing: [] });
    const once = readFileSync(file, 'utf8');
    expect(once).toContain(endSession.replace);
    expect(once).toContain(terminalGrace.replace);
    expect(patchServer(dir)).toEqual({ applied: all, missing: [] });
    expect(readFileSync(file, 'utf8')).toBe(once);

    writeFileSync(file, 'var a={};');
    expect(patchServer(dir)).toEqual({ applied: [], missing: all });
    expect(patchServer(join(dir, 'nothing'))).toEqual({ applied: [], missing: all });
  });

  const archive = bundledArchive(currentArch());
  it.skipIf(!archive)('every patch applies to the pinned server, which still parses', () => {
    const dir = newRoot();
    execFileSync('tar', ['-xzf', archive!, '-C', dir, './out/server-main.js'], { stdio: 'pipe' });
    expect(patchServer(dir)).toEqual({ applied: SERVER_PATCHES.map((p) => p.name), missing: [] });
    execFileSync(process.execPath, ['--check', join(dir, 'out', 'server-main.js')], { stdio: 'pipe' });
  });
});
