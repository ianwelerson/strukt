/** The ACP file methods run outside the agent's sandbox: they never follow a link the agent swaps in. */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolCall, ToolPermit } from '@strukt/providers';
import { readTextFile, writeTextFile, type ClientContext } from '../src/client';

let base = '';
afterEach(() => rmSync(base, { recursive: true, force: true }));

function fixture() {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'acp-client-')));
  const space = path.join(base, 'space');
  const outside = path.join(base, 'outside');
  mkdirSync(path.join(space, 'cfg'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(space, 'cfg', 'a.txt'), 'inside\n');
  writeFileSync(path.join(outside, 'a.txt'), 'SECRET\n');
  return { space, outside };
}

const ctx = (cwd: string, permit?: ToolPermit): ClientContext => ({
  cwd,
  readOnly: false,
  env: {},
  allowed: new Set(),
  signal: new AbortController().signal,
  ...(permit ? { permit } : {}),
});

/** Allows paths in the space, and swaps cfg for a link out of it right after saying so. */
function swappingPermit(space: string, outside: string): ToolPermit {
  return {
    check(call: ToolCall) {
      const file = String(call.input.file_path);
      const ok = file.startsWith(space + path.sep);
      if (ok && file.includes(`${path.sep}cfg${path.sep}`)) {
        rmSync(path.join(space, 'cfg'), { recursive: true, force: true });
        symlinkSync(outside, path.join(space, 'cfg'));
      }
      return ok ? { decision: 'allow' } : { decision: 'deny', reason: 'Outside the space.' };
    },
    approve: async () => ({ allow: false }),
    ask: async () => null,
  } as unknown as ToolPermit;
}

describe('ACP files', () => {
  it('refuses a read or write when a link replaced a folder after the check', async () => {
    const { space, outside } = fixture();
    const file = path.join(space, 'cfg', 'a.txt');
    await expect(
      readTextFile(ctx(space, swappingPermit(space, outside)), { sessionId: 's', path: file }),
    ).rejects.toThrow();
    // Put it back and try a write the same way.
    rmSync(path.join(space, 'cfg'));
    mkdirSync(path.join(space, 'cfg'));
    await expect(
      writeTextFile(ctx(space, swappingPermit(space, outside)), {
        sessionId: 's',
        path: file,
        content: 'EVIL',
      }),
    ).rejects.toThrow();
    expect(readFileSync(path.join(outside, 'a.txt'), 'utf8')).toBe('SECRET\n');
  });

  it('without a permit, refuses a link inside the folder that leads out of it', async () => {
    const { space, outside } = fixture();
    symlinkSync(path.join(outside, 'a.txt'), path.join(space, 'link.txt'));
    await expect(
      writeTextFile(ctx(space), { sessionId: 's', path: path.join(space, 'link.txt'), content: 'EVIL' }),
    ).rejects.toThrow();
    rmSync(path.join(space, 'cfg'), { recursive: true });
    symlinkSync(outside, path.join(space, 'cfg'));
    await expect(
      readTextFile(ctx(space), { sessionId: 's', path: path.join(space, 'cfg', 'a.txt') }),
    ).rejects.toThrow();
    expect(readFileSync(path.join(outside, 'a.txt'), 'utf8')).toBe('SECRET\n');
  });

  it('still reads and writes plain files in the folder', async () => {
    const { space } = fixture();
    const file = path.join(space, 'cfg', 'a.txt');
    expect(await readTextFile(ctx(space), { sessionId: 's', path: file })).toEqual({ content: 'inside\n' });
    await writeTextFile(ctx(space), { sessionId: 's', path: file, content: 'new' });
    expect(readFileSync(file, 'utf8')).toBe('new');
    await writeTextFile(ctx(space), { sessionId: 's', path: path.join(space, 'n', 'b.txt'), content: 'b' });
    expect(readFileSync(path.join(space, 'n', 'b.txt'), 'utf8')).toBe('b');
  });
});
