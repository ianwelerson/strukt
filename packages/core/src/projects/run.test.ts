import { describe, expect, it } from 'vitest';
import { gitAuthArgs, keepLine, plainText, runProgram, shellQuote, shownLines } from './run';

describe('running clones and starters', () => {
  it('keeps plain lines: no colors or cursor moves, and progress redraws one line', () => {
    expect(plainText('\u001b[32m✔\u001b[0m Done\u001b[2K\u001b[1G')).toBe('✔ Done');
    const lines: string[] = [];
    keepLine(lines, 'Cloning into web');
    keepLine(lines, '\rReceiving objects: 10%');
    keepLine(lines, '\rReceiving objects: 90%');
    keepLine(lines, 'done.');
    expect(shownLines(lines)).toEqual(['Cloning into web', 'Receiving objects: 90%', 'done.']);
  });

  it('closes input, so a program that asks gets no answer, and stops one that keeps waiting', async () => {
    const lines: string[] = [];
    const asked = runProgram('sh', ['-c', 'read answer || echo "no answer"; exit 3'], {
      cwd: process.cwd(),
      env: process.env,
      onLine: (l) => lines.push(l),
    });
    expect(await asked.done).toMatchObject({ code: 3, idle: false });
    expect(lines).toEqual(['no answer']);

    const waits = runProgram('sh', ['-c', 'echo start; sleep 5'], {
      cwd: process.cwd(),
      env: process.env,
      onLine: () => {},
      idleMs: 100,
    });
    expect(await waits.done).toMatchObject({ idle: true });
    const missing = runProgram('strukt-no-such-program', [], {
      cwd: process.cwd(),
      env: process.env,
      onLine: () => {},
    });
    expect(await missing.done).toMatchObject({ missing: true });
  });

  it('hands the sign-in to git through the environment only', () => {
    const { args, env } = gitAuthArgs({ username: 'x-access-token', password: 'ghp_secret' });
    expect(args.join(' ')).not.toContain('ghp_secret');
    expect(env).toEqual({ STRUKT_GIT_USERNAME: 'x-access-token', STRUKT_GIT_PASSWORD: 'ghp_secret' });
    expect(gitAuthArgs(null)).toEqual({ args: [], env: {} });
    expect(shellQuote('a b')).toBe("'a b'");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
    expect(shellQuote('@/*')).toBe("'@/*'");
  });
});
