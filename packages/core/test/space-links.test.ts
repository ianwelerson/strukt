/**
 * An agent can't read outside its sandbox, but it can make a symlink in its space. Strukt reads
 * and writes some of the space's folders itself, outside the sandbox, so it must not follow
 * links the agent made there (D19.4).
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyAttachments, saveAttachment, spaceNotes } from '../src/ai';

let base: string;
let space: string;
let outside: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-space-links-')));
  space = path.join(base, 'space');
  outside = path.join(base, 'private-notes');
  mkdirSync(path.join(space, '.strukt'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'diary.md'), 'not for the agent');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("links the agent made in its space's .strukt", () => {
  it("never carry another folder's notes into the agent's prompt", async () => {
    symlinkSync(outside, path.join(space, '.strukt', 'local'));
    expect(await spaceNotes(space)).not.toContain('not for the agent');
    rmSync(path.join(space, '.strukt', 'local'));
    mkdirSync(path.join(space, '.strukt', 'local'));
    writeFileSync(path.join(space, '.strukt', 'local', 'brief.md'), 'the brief');
    expect(await spaceNotes(space)).toContain('the brief');
  });

  it('never take your attachments somewhere else', async () => {
    mkdirSync(path.join(space, '.strukt', 'local'));
    symlinkSync(outside, path.join(space, '.strukt', 'local', 'attachments'));
    await expect(saveAttachment(space, 'shot.png', new Uint8Array([1]))).rejects.toThrow(/link/);
    const file = path.join(base, 'brief.txt');
    writeFileSync(file, 'x');
    await expect(copyAttachments(space, [{ name: 'brief.txt', path: file }])).rejects.toThrow(/link/);
    expect(existsSync(path.join(outside, 'shot.png'))).toBe(false);
    expect(existsSync(path.join(outside, 'brief.txt'))).toBe(false);
  });
});
