import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error: a plain ESM script with no types.
import { archProblems, listBinaries, machOArchs, versionProblems } from '../scripts/check-build.mjs';
// @ts-expect-error: a plain ESM script with no types.
import { findMade, makeNames, parseArgs } from '../scripts/check-make.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'strukt-check-make-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const X64 = 0x01000007;
const ARM64 = 0x0100000c;

/** A thin 64-bit Mach-O header: magic, cpu type, subtype, file type. */
function thin(cpu: number, fileType = 2): Buffer {
  const b = Buffer.alloc(32);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(cpu, 4);
  b.writeUInt32LE(fileType, 12);
  return b;
}

/** A universal header with one 20-byte entry per cpu. */
function fat(...cpus: number[]): Buffer {
  const b = Buffer.alloc(8 + cpus.length * 20);
  b.writeUInt32BE(0xcafebabe, 0);
  b.writeUInt32BE(cpus.length, 4);
  cpus.forEach((cpu, i) => b.writeUInt32BE(cpu, 8 + i * 20));
  return b;
}

describe('the Mac type of each binary', () => {
  it('reads thin and universal Mach-O headers', () => {
    expect(machOArchs(thin(ARM64))).toEqual(['arm64']);
    expect(machOArchs(thin(X64))).toEqual(['x64']);
    expect(machOArchs(fat(X64, ARM64))).toEqual(['x64', 'arm64']);
  });

  it('ignores object files, Java classes and everything else', () => {
    expect(machOArchs(thin(X64, 1))).toBeNull();
    const javaClass = Buffer.alloc(8);
    javaClass.writeUInt32BE(0xcafebabe, 0);
    javaClass.writeUInt32BE(52, 4);
    expect(machOArchs(javaClass)).toBeNull();
    expect(machOArchs(Buffer.from('#!/bin/sh\necho hi\n'))).toBeNull();
    expect(machOArchs(Buffer.alloc(4))).toBeNull();
  });

  it('names the binaries that would not run on the Mac type being built', () => {
    const binaries = [
      { file: 'Contents/MacOS/Strukt', archs: ['x64'] },
      { file: 'Contents/Resources/runtime/node_modules/claude', archs: ['arm64'] },
      { file: 'Contents/Resources/runtime/fsevents.node', archs: ['x64', 'arm64'] },
    ];
    expect(archProblems(binaries, 'x64')).toEqual([
      "1 of 3 binaries don't run on x64:",
      'Contents/Resources/runtime/node_modules/claude (arm64)',
    ]);
    expect(archProblems(binaries.slice(0, 1), 'x64')).toEqual([]);
    expect(archProblems([], 'x64')).toEqual(['The app holds no binaries to check.']);
  });

  it('finds every binary in an app folder', () => {
    const app = path.join(root, 'Strukt.app');
    mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
    writeFileSync(path.join(app, 'Contents/MacOS/Strukt'), thin(X64));
    writeFileSync(path.join(app, 'Contents/Info.plist'), '<plist/>');
    expect(listBinaries(app)).toEqual([{ file: path.join('Contents', 'MacOS', 'Strukt'), archs: ['x64'] }]);
  });

  it("fails an app whose bundle id isn't Strukt's", () => {
    const runtime = { version: '1.0.0', build: 'abc', strukt: { signed: false } };
    expect(
      versionProblems({ plistVersion: '1.0.0', bundleId: 'dev.strukt.app', runtime }, { version: '1.0.0' }),
    ).toEqual([]);
    expect(
      versionProblems({ plistVersion: '1.0.0', bundleId: 'com.other', runtime }, { version: '1.0.0' }),
    ).toEqual(['The bundle id is com.other, not dev.strukt.app.']);
  });
});

describe('the make folder', () => {
  it("finds one version's DMG and ZIP for one Mac type", () => {
    const make = path.join(root, 'make');
    const names = makeNames('0.9.1-alpha.1', 'x64');
    expect(names).toEqual({
      dmg: 'Strukt-0.9.1-alpha.1-x64.dmg',
      zip: 'Strukt-darwin-x64-0.9.1-alpha.1.zip',
    });
    mkdirSync(path.join(make, 'dmg/x64'), { recursive: true });
    mkdirSync(path.join(make, 'zip/darwin/x64'), { recursive: true });
    mkdirSync(path.join(make, 'dmg/arm64'), { recursive: true });
    writeFileSync(path.join(make, 'dmg/x64', names.dmg), '');
    writeFileSync(path.join(make, 'zip/darwin/x64', names.zip), '');
    writeFileSync(path.join(make, 'dmg/arm64/Strukt-0.9.1-alpha.1-arm64.dmg'), '');
    expect(findMade(make, '0.9.1-alpha.1', 'x64')).toEqual({
      dmg: path.join(make, 'dmg/x64', names.dmg),
      zip: path.join(make, 'zip/darwin/x64', names.zip),
    });
    expect(() => findMade(make, '0.9.1-alpha.1', 'arm64')).toThrow(/Strukt-darwin-arm64-0.9.1-alpha.1.zip/);
  });

  it('needs the folder, the version and the Mac type', () => {
    expect(parseArgs(['out/make', '--arch', 'x64', '--version', 'v1.0.0', '--signed=no'])).toMatchObject({
      version: '1.0.0',
      arch: 'x64',
      signed: false,
      notarized: false,
    });
    expect(() => parseArgs(['out/make', '--version', '1.0.0'])).toThrow(/--arch/);
    expect(() => parseArgs(['out/make', '--arch', 'ppc', '--version', '1.0.0'])).toThrow(/arm64 or x64/);
    expect(() => parseArgs(['--arch', 'x64', '--version', '1.0.0'])).toThrow(/make folder/);
  });
});
