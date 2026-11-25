/**
 * Connect Claude through the real spawn path: `/bin/sh`, `cat`, `/usr/bin/script` and a fake
 * `claude` on PATH, started from Node with pipe stdio the way the engine starts it. On macOS
 * those pipes are sockets, which `script` can't start on by itself.
 */
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { memorySecretStore, SECRET_NAMES } from '@strukt/providers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClaudeConnect, type ClaudeConnectState } from '../src/claudeConnect';

const TOKEN = `sk-ant-oat01-${'a1B2_c3-'.repeat(12)}`;
const canRun = process.platform === 'darwin' && existsSync('/usr/bin/script');

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'strukt-claude-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A `claude` that draws the sign-in screen, asks for a code, then prints a token. */
async function fakeClaude(body?: string) {
  const file = path.join(dir, 'claude');
  await writeFile(
    file,
    body ??
      [
        '#!/bin/sh',
        '[ "$1" = "setup-token" ] || exit 2',
        // A terminal of its own, as the real CLI needs.
        '[ -t 0 ] || { echo "not a terminal" >&2; exit 3; }',
        'printf "Opening browser to sign in\\r\\n"',
        `printf "If it didn't open: https://claude.ai/oauth/authorize?code=true&client_id=fake\\r\\n"`,
        'printf "Paste code here if prompted > "',
        'read code',
        `printf "%s" "$code" > "${path.join(dir, 'code')}"`,
        'printf "\\r\\nYour OAuth token (valid for one year):\\r\\n\\r\\n"',
        `printf "${TOKEN}\\r\\n"`,
        'sleep 30',
      ].join('\n'),
  );
  await chmod(file, 0o755);
}

async function until(read: () => ClaudeConnectState, want: (s: ClaudeConnectState) => boolean) {
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    if (want(read())) return read();
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Still ${JSON.stringify(read())}`);
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.runIf(canRun)('Connect Claude through script, from Node with pipe stdio', () => {
  const env = () => ({ PATH: `${dir}:/usr/bin:/bin`, HOME: dir });

  it('reads the sign-in page and the code prompt, types the code and saves the token', async () => {
    await fakeClaude();
    const secrets = memorySecretStore();
    let connected = 0;
    const connect = createClaudeConnect({ secrets, env: env(), onConnected: () => connected++ });
    connect.start();
    const asking = await until(connect.state, (s) => s.status === 'needs_code' || s.status === 'failed');
    expect(asking).toEqual({
      status: 'needs_code',
      url: 'https://claude.ai/oauth/authorize?code=true&client_id=fake',
    });
    connect.code({ code: 'abc-123' });
    await until(connect.state, (s) => s.status === 'done' || s.status === 'failed');
    expect(connect.state()).toEqual({ status: 'done' });
    expect(await secrets.get(SECRET_NAMES.claudeOauthToken)).toBe(TOKEN);
    expect(await readFile(path.join(dir, 'code'), 'utf8')).toBe('abc-123');
    expect(connected).toBe(1);
  });

  it('says the CLI is missing when there is no claude', async () => {
    const connect = createClaudeConnect({
      secrets: memorySecretStore(),
      env: env(),
      onConnected: () => {},
    });
    connect.start();
    const ended = await until(connect.state, (s) => s.status === 'failed');
    expect(ended).toEqual({
      status: 'failed',
      error: 'The Claude CLI isn’t installed. Install Claude Code first.',
    });
  });

  it('ends claude too when you cancel', async () => {
    await fakeClaude(
      ['#!/bin/sh', `echo $$ > "${path.join(dir, 'pid')}"`, 'printf "Paste code here > "', 'sleep 30'].join(
        '\n',
      ),
    );
    const connect = createClaudeConnect({ secrets: memorySecretStore(), env: env(), onConnected: () => {} });
    connect.start();
    await until(connect.state, (s) => s.status === 'needs_code');
    const pid = Number(await readFile(path.join(dir, 'pid'), 'utf8'));
    expect(alive(pid)).toBe(true);
    connect.cancel();
    const end = Date.now() + 5000;
    while (alive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
    expect(alive(pid)).toBe(false);
  });
});
