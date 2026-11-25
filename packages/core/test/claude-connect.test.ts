import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { KeychainError, memorySecretStore, SECRET_NAMES } from '@strukt/providers';
import type { Logger } from '@strukt/shared';
import { describe, expect, it } from 'vitest';
import {
  createClaudeConnect,
  readSetupOutput,
  setupTokenFailure,
  tokenFromPaste,
} from '../src/claudeConnect';

// Shaped like a real one, but fake: what setup-token prints is all that matters here.
const TOKEN = `sk-ant-oat01-${'a1B2_c3-'.repeat(12)}`;

function fakeCli() {
  const proc = new EventEmitter() as ChildProcess & EventEmitter;
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  const typed: string[] = [];
  stdin.on('data', (d: Buffer) => typed.push(d.toString()));
  Object.assign(proc, { stdout, stderr: new PassThrough(), stdin, exitCode: null, kill: () => true });
  let env: Record<string, string | undefined> = {};
  return {
    proc,
    typed,
    env: () => env,
    start: (e: Record<string, string | undefined>) => ((env = e), proc),
    say: (text: string) => stdout.write(text),
  };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('Connect Claude', () => {
  it('reads the sign-in page, then saves the token it prints, and uses the CLI login', async () => {
    const secrets = memorySecretStore();
    const cli = fakeCli();
    let connected = 0;
    const c = createClaudeConnect({
      secrets,
      onConnected: () => connected++,
      start: cli.start,
      env: { PATH: '/bin', ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_OAUTH_TOKEN: 'old' },
    });
    expect(c.start()).toEqual({ status: 'waiting', url: null });
    // No API key or old token: the CLI must make a new one from your account.
    expect(cli.env().ANTHROPIC_API_KEY).toBeUndefined();
    expect(cli.env().CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    cli.say('\x1b[2mBrowser didn’t open? Use the url below to sign in\x1b[0m\r\n');
    cli.say('https://claude.ai/oauth/authorize?code=true&client_id=abc\r\n');
    await tick();
    expect(c.state()).toEqual({
      status: 'waiting',
      url: 'https://claude.ai/oauth/authorize?code=true&client_id=abc',
    });
    cli.say(`\x1b[32m✓ Long-lived authentication token created successfully!\x1b[0m\r\n`);
    cli.say(`Your OAuth token (valid for 1 year):\r\n\x1b[33m${TOKEN}\x1b[0m\r\n`);
    await tick();
    expect(c.state()).toEqual({ status: 'done' });
    expect(await secrets.get(SECRET_NAMES.claudeOauthToken)).toBe(TOKEN);
    expect(await c.connected()).toBe(true);
    expect(connected).toBe(1);
    await c.disconnect();
    expect(await c.connected()).toBe(false);
  });

  it('asks for the code when the browser shows one, and types it in', async () => {
    const cli = fakeCli();
    const c = createClaudeConnect({ secrets: memorySecretStore(), onConnected: () => {}, start: cli.start });
    c.start();
    cli.say('Paste code here if prompted > ');
    await tick();
    expect(c.state().status).toBe('needs_code');
    c.code({ code: ' abc#def ' });
    expect(cli.typed.join('')).toBe('abc#def\r');
    expect(c.state().status).toBe('waiting');
  });

  it('says why when it ends without a token, and cancels cleanly', async () => {
    const cli = fakeCli();
    const c = createClaudeConnect({ secrets: memorySecretStore(), onConnected: () => {}, start: cli.start });
    c.start();
    cli.say('This feature requires a Claude subscription.\n');
    await tick();
    cli.proc.emit('exit', 1);
    expect(c.state()).toEqual({
      status: 'failed',
      error: 'This needs a Claude subscription. Use an API key instead.',
    });
    c.start();
    expect(c.cancel()).toEqual({ status: 'idle' });
    expect(() => c.code({ code: 'abcd' })).toThrow(/Nothing is waiting/);
  });

  it('reads the real CLI screen, which moves the cursor instead of printing spaces', () => {
    // Trimmed from what setup-token draws: words are placed with ESC[<col>G, the link is an OSC 8.
    const link = 'https://claude.com/cai/oauth/authorize?code=true&client_id=abc&state=xyz';
    const screen =
      '\x1b[2G\x1b[1mThis\x1b[7Gwill\x1b[12Gguide\x1b[18Gyou\x1b[22Gthrough\x1b[22m\r\r\n' +
      "\r\x1b[1C\x1b[1A\x1b[38;2;153;153;153mBrowser didn't open? Use the url below to sign in (c to copy)\x1b[39m\r\r\n" +
      `\x1b]8;id=p6;${link}\x07\x1b[38;2;153;153;153m${link}\x1b[39m\x1b]8;;\x07\r\r\n` +
      '\x1b[2G\x1b[38;2;153;153;153mHold\x1b[7GFn\x1b[10Gwhile\x1b[39m\r\r\n' +
      '\x1b[2GPaste\x1b[8Gcode\x1b[13Ghere\x1b[18Gif\x1b[21Gprompted\x1b[30G>\r\r\n';
    expect(readSetupOutput(screen)).toEqual({ url: link, needsCode: true, token: null });
    const done = `\x1b[2GYour\x1b[7GOAuth\x1b[13Gtoken\x1b[19G(valid\x1b[26Gfor\x1b[30G1\x1b[32Gyear):\r\r\n\r\r\n\x1b[2G${TOKEN}\r\r\n\x1b[2GStore\x1b[8Gthis\r\r\n`;
    expect(readSetupOutput(done).token).toBe(TOKEN);
  });

  it('takes a code while waiting, even when the prompt was not spotted', async () => {
    const cli = fakeCli();
    const c = createClaudeConnect({ secrets: memorySecretStore(), onConnected: () => {}, start: cli.start });
    c.start();
    c.code({ code: 'wxyz' });
    expect(cli.typed.join('')).toBe('wxyz\r');
  });

  it('saves a token pasted from Terminal and stops the sign-in under way', async () => {
    const secrets = memorySecretStore();
    const cli = fakeCli();
    let connected = 0;
    const c = createClaudeConnect({ secrets, onConnected: () => connected++, start: cli.start });
    c.start();
    expect(await c.saveToken({ token: `  ${TOKEN}\n` })).toEqual({ status: 'done' });
    expect(await secrets.get(SECRET_NAMES.claudeOauthToken)).toBe(TOKEN);
    expect(connected).toBe(1);
    // A token in a new shape still goes through; text with spaces does not.
    expect(tokenFromPaste('new-format-token-0123456789abcdef')).toBe('new-format-token-0123456789abcdef');
    expect(tokenFromPaste('Your OAuth token is below, copy it')).toBeNull();
    await expect(c.saveToken({ token: 'this is not a token at all' })).rejects.toThrow(
      /Paste only the token/,
    );
  });

  it('joins a token that wrapped across lines', () => {
    const half = Math.floor(TOKEN.length / 2);
    const out = `Your OAuth token (valid for 1 year):\n${TOKEN.slice(0, half)}\n${TOKEN.slice(half)}\nStore this token`;
    expect(readSetupOutput(out).token).toBe(TOKEN);
  });

  it('names the cause only when the output says exactly that, and the general message otherwise', () => {
    const general = 'The sign-in ended before a token came back. Try again.';
    const subscription = 'This needs a Claude subscription. Use an API key instead.';
    expect(setupTokenFailure('This feature requires a Claude Max subscription.')).toBe(subscription);
    expect(setupTokenFailure('Error: Claude subscription required')).toBe(subscription);
    // Common words that used to pass for a cause.
    expect(setupTokenFailure('Your subscription renews soon. Request not allowed: rate limited.')).toBe(
      general,
    );
    expect(setupTokenFailure('Using provider settings from ~/.claude')).toBe(general);
    expect(setupTokenFailure('Error: config file not found')).toBe(general);
    expect(setupTokenFailure('sh: claude: command not found')).toMatch(/isn’t installed/);
    expect(setupTokenFailure('', 127)).toMatch(/isn’t installed/);
  });

  it('logs why the Keychain refused the token, without the token, and says so', async () => {
    const logged: unknown[] = [];
    const log = { warn: (o: unknown) => logged.push(o), info: () => {} } as unknown as Logger;
    const secrets = {
      ...memorySecretStore(),
      set: async (_n: string, v: string) =>
        Promise.reject(new KeychainError('locked', `Your Keychain is locked (${v}).`)),
    };
    const cli = fakeCli();
    const c = createClaudeConnect({ secrets, onConnected: () => {}, start: cli.start, log });
    c.start();
    cli.say(`Your OAuth token (valid for 1 year):\n${TOKEN}\n`);
    await tick();
    expect(c.state()).toMatchObject({ status: 'failed', error: expect.stringMatching(/Keychain is locked/) });
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged)).toMatch(/locked/);
    expect(JSON.stringify(logged)).not.toContain(TOKEN);
    expect(JSON.stringify(c.state())).not.toContain(TOKEN);
  });
});
