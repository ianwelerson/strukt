import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import {
  childPids,
  clonefile,
  diskUsage,
  freeShare,
  keepAwake,
  listProcesses,
  processDetails,
  processFootprint,
  readMemory,
  releaseAwake,
  watchPressure,
} from '../src';

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-native-'));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe.runIf(process.platform === 'darwin')('native-darwin', () => {
  it('clones a whole directory tree, and the clone is independent', async () => {
    const src = path.join(tmp, 'node_modules');
    await mkdir(path.join(src, 'pkg/lib'), { recursive: true });
    await writeFile(path.join(src, 'pkg/lib/index.js'), 'module.exports = 1;\n');
    await writeFile(path.join(src, 'pkg/package.json'), '{"name":"pkg"}');
    const dst = path.join(tmp, 'space-node_modules');
    clonefile(src, dst);
    expect((await readdir(path.join(dst, 'pkg'))).sort()).toEqual(['lib', 'package.json']);
    await writeFile(path.join(dst, 'pkg/lib/index.js'), 'changed');
    expect(await readFile(path.join(src, 'pkg/lib/index.js'), 'utf8')).toBe('module.exports = 1;\n');
  });

  it('measures a folder and tells what APFS clones share', async () => {
    const src = path.join(tmp, 'a');
    await mkdir(src);
    await writeFile(path.join(src, 'big.bin'), Buffer.alloc(1024 * 1024, 7));
    await writeFile(path.join(src, 'small.txt'), 'hi');
    const own = await diskUsage(src);
    expect(own.files).toBe(2);
    expect(own.logical).toBe(1024 * 1024 + 2);
    expect(own.allocated).toBeGreaterThanOrEqual(1024 * 1024);
    clonefile(src, path.join(tmp, 'b'));
    const clone = await diskUsage(path.join(tmp, 'b'));
    expect(clone.logical).toBe(own.logical);
    if (clone.privateKnown) expect(clone.private).toBeLessThan(clone.allocated / 2);
    await expect(diskUsage(path.join(tmp, 'missing'))).resolves.toMatchObject({ files: 0 });
  });

  it('fails clearly when the destination exists', async () => {
    await writeFile(path.join(tmp, 'a'), 'a');
    await writeFile(path.join(tmp, 'b'), 'b');
    expect(() => clonefile(path.join(tmp, 'a'), path.join(tmp, 'b'))).toThrow(/clonefile: File exists/);
  });

  it('rejects bad arguments', () => {
    expect(() => (clonefile as unknown as (a: unknown, b: unknown) => void)(1, 2)).toThrow(TypeError);
    expect(() => processFootprint(-1)).toThrow(TypeError);
  });

  it('reads system memory and pressure', () => {
    const m = readMemory();
    expect(m.total).toBe(os.totalmem());
    expect(m.free).toBeGreaterThan(0);
    expect([1, 2, 4]).toContain(m.pressure);
    expect(m.available).toBeGreaterThanOrEqual(0);
    expect(m.available).toBeLessThanOrEqual(100);
    const share = freeShare(m);
    expect(share).toBe(m.available! / 100);
    expect(share).toBeGreaterThan(0);
    expect(share).toBeLessThanOrEqual(1);
  });

  it("reads a process's footprint", () => {
    const bytes = processFootprint(process.pid);
    expect(bytes).toBeGreaterThan(10 * 1024 * 1024);
    expect(bytes).toBeLessThan(os.totalmem());
  });

  it('lists your processes, a tree of children, and only STRUKT_ markers from the environment', async () => {
    // A child we start ourselves, with a marker and a secret-looking variable.
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'marker-arg'], {
      env: { ...process.env, STRUKT_PROCESS: 'test', STRUKT_SPACE_ID: 'spc_native', MY_TOKEN: 'shh' },
      stdio: 'ignore',
    });
    try {
      await new Promise((r) => setTimeout(r, 200));
      const pid = child.pid!;
      const all = listProcesses();
      const me = all.find((p) => p.pid === process.pid)!;
      expect(me).toBeDefined();
      expect(me.footprint).toBeGreaterThan(0);
      expect(me.cpuNs).toBeGreaterThan(0);
      expect(me.startMs).toBeLessThanOrEqual(Date.now());
      const entry = all.find((p) => p.pid === pid)!;
      expect(entry.ppid).toBe(process.pid);
      expect(entry.stopped).toBe(false);
      expect(childPids(process.pid)).toContain(pid);

      const details = processDetails(pid)!;
      expect(details.args).toContain('marker-arg');
      expect(details.env).toEqual(
        expect.objectContaining({ STRUKT_PROCESS: 'test', STRUKT_SPACE_ID: 'spc_native' }),
      );
      expect(Object.keys(details.env).every((k) => k.startsWith('STRUKT_'))).toBe(true);
      expect(JSON.stringify(details)).not.toContain('shh');

      // A stopped child shows as stopped (we only ever signal our own child here).
      process.kill(pid, 'SIGSTOP');
      await new Promise((r) => setTimeout(r, 100));
      expect(listProcesses().find((p) => p.pid === pid)?.stopped).toBe(true);
      process.kill(pid, 'SIGCONT');
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('answers null for a process that is gone', async () => {
    const child = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
    const pid = child.pid!;
    await new Promise((r) => child.once('exit', r));
    await new Promise((r) => setTimeout(r, 50));
    expect(processDetails(pid)).toBeNull();
    expect(() => processDetails(0)).toThrow(TypeError);
    expect(() => childPids(-3)).toThrow(TypeError);
  });

  it('watches memory pressure and stops when closed', () => {
    const watch = watchPressure(() => {});
    expect(typeof watch.close).toBe('function');
    watch.close();
    watch.close();
    expect(() => (watchPressure as unknown as (x: unknown) => unknown)(1)).toThrow(TypeError);
  });

  it('holds and releases a keep-awake assertion', () => {
    const id = keepAwake('Strukt test: an AI turn is running');
    expect(id).toBeGreaterThan(0);
    expect(releaseAwake(id)).toBe(true);
    expect(() => keepAwake('')).toThrow(TypeError);
  });
});
