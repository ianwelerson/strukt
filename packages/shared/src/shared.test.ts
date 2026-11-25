import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createLogger,
  defaultConfig,
  loadConfig,
  newId,
  newToken,
  parseConfig,
  redact,
  redactText,
  REDACTED,
  StruktError,
  struktHome,
  struktPaths,
} from './index';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-shared-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('paths', () => {
  it('defaults to Application Support', () => {
    expect(struktHome({})).toMatch(/Library\/Application Support\/strukt$/);
  });

  it('honours STRUKT_HOME', () => {
    expect(struktHome({ STRUKT_HOME: '/tmp/x' })).toBe('/tmp/x');
    expect(struktHome({ STRUKT_HOME: '  ' })).toMatch(/strukt$/);
  });

  it('puts every file under the home folder', () => {
    const p = struktPaths('/data');
    expect(p.socket).toBe('/data/daemon.sock');
    expect(p.db).toBe('/data/strukt.db');
    expect(p.runtime).toBe('/data/daemon.json');
    expect(p.daemonLog).toBe('/data/logs/daemon.log');
  });
});

describe('config', () => {
  it('fills every default from an empty object', () => {
    const c = defaultConfig();
    expect(c.daemon.idleShutdownMinutes).toBe(10);
    expect(c.engine.tickMs).toBe(1000);
    expect(c.housekeeping.awaySlowdown).toBe(6);
    expect(c.housekeeping.awayAfterMinutes).toBe(15);
  });

  it('keeps given values and defaults the rest', () => {
    const c = parseConfig({ daemon: { idleShutdownMinutes: 0 } });
    expect(c.daemon.idleShutdownMinutes).toBe(0);
    expect(c.daemon.logLevel).toBe('info');
  });

  it('rejects invalid values with the field named', () => {
    expect(() => parseConfig({ engine: { tickMs: 1 } })).toThrow(/engine\.tickMs/);
    try {
      parseConfig({ daemon: { logLevel: 'loud' } });
    } catch (e) {
      expect(e).toBeInstanceOf(StruktError);
      expect((e as StruktError).code).toBe('INVALID_INPUT');
    }
  });

  it('reads config.json and treats a missing file as defaults', () => {
    const dir = tempDir();
    const file = join(dir, 'config.json');
    expect(loadConfig(file)).toEqual(defaultConfig());
    writeFileSync(file, JSON.stringify({ engine: { tickMs: 250 } }));
    expect(loadConfig(file).engine.tickMs).toBe(250);
    writeFileSync(file, '{ nope');
    expect(() => loadConfig(file)).toThrow(/not valid JSON/);
  });
});

describe('redaction', () => {
  it('removes credentials from free text', () => {
    const text = [
      'Authorization: Bearer abc.def-ghi',
      'key sk-ant-api03-ABCDEFGHIJKLMNOP',
      'gh ghp_ABCDEFGHIJKLMNOPQRSTUV123456',
      'linear lin_api_ABCDEFGHIJKLMNOPQRST',
      'token=hunter2&x=1',
      `daemon ${'a'.repeat(64)}`,
    ].join('\n');
    const out = redactText(text);
    for (const leak of ['abc.def-ghi', 'ABCDEFGHIJKLMNOP', 'ghp_', 'lin_api_', 'hunter2', 'a'.repeat(64)]) {
      expect(out).not.toContain(leak);
    }
    expect(out).toContain(REDACTED);
  });

  it('drops query strings from links', () => {
    expect(redactText('open https://preview.example.dev/page?share=xyz#top')).toBe(
      `open https://preview.example.dev/page?${REDACTED}#top`,
    );
  });

  it('replaces secret keys at any depth without touching other fields', () => {
    const out = redact({
      user: 'me',
      nested: { apiKey: 'k', list: [{ token: 't', ok: 1 }] },
      password: null,
    });
    expect(out).toEqual({
      user: 'me',
      nested: { apiKey: REDACTED, list: [{ token: REDACTED, ok: 1 }] },
      password: null,
    });
  });

  it('copes with cycles', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a.self = a;
    expect(redact(a)).toEqual({ name: 'a', self: '[circular]' });
  });
});

describe('logger', () => {
  function capture() {
    const lines: Record<string, unknown>[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        for (const line of String(chunk).split('\n').filter(Boolean)) lines.push(JSON.parse(line));
        done();
      },
    });
    return { lines, stream };
  }

  it('never writes secrets from fields, messages or errors', () => {
    const { lines, stream } = capture();
    const log = createLogger({ stream, level: 'info' });
    const token = newToken();
    log.info(
      { token, headers: { authorization: `Bearer ${token}` }, project: 'web' },
      `started with ${token}`,
    );
    log.error({ err: new Error(`call failed: token=${token}`) }, 'failed');
    const text = JSON.stringify(lines);
    expect(text).not.toContain(token);
    expect(lines[0]).toMatchObject({ project: 'web', token: REDACTED, msg: `started with ${REDACTED}` });
    expect(lines[1]).toMatchObject({ msg: 'failed', err: { message: `call failed: token=${REDACTED}` } });
  });

  it('writes to a file', () => {
    const file = join(tempDir(), 'logs', 'daemon.log');
    const log = createLogger({ file });
    log.info({ apiKey: 'sk-ant-zzzzzzzzzzzzzzzz' }, 'hello');
    log.flush();
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('hello');
    expect(text).not.toContain('zzzz');
  });
});

describe('ids', () => {
  it('are prefixed, unique and sort by time', async () => {
    const a = newId('spc');
    await new Promise((r) => setTimeout(r, 2));
    const b = newId('spc');
    expect(a).toMatch(/^spc_[0-9a-z]{17}$/);
    expect(a < b).toBe(true);
    expect(newToken()).toMatch(/^[0-9a-f]{64}$/);
  });
});
