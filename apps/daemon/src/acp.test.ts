/** The engine's side of local ACP commands (D26.5, D26.6): checks, a real start and the sign-in. */
import { memorySecretStore } from '@strukt/providers';
import { FAKE_ACP_AGENT } from '@strukt/provider-acp/testing';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { acpHooks, resolveExecutable } from './acp';

const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'acp-engine-')));
const home = path.join(base, 'home');
mkdirSync(home, { recursive: true });
afterAll(() => rmSync(base, { recursive: true, force: true }));

const agent = {
  name: 'Fake',
  command: process.execPath,
  args: [FAKE_ACP_AGENT],
  stateDir: path.join(home, '.fake-acp'),
};

describe('local ACP commands in the engine', () => {
  const opened: string[] = [];
  const hooks = acpHooks({
    secrets: memorySecretStore(),
    struktHome: path.join(base, 'strukt'),
    home,
    env: { PATH: process.env.PATH, HOME: home, FAKE_ACP_HOME: path.join(home, '.fake-acp') },
    openTerminal: async (file) => {
      opened.push(readFileSync(file, 'utf8'));
    },
  });

  it('finds the program on the PATH or by its full path, and refuses one that isn’t there', () => {
    expect(resolveExecutable('sh', '/usr/bin:/bin')).toMatch(/\/sh$/);
    expect(resolveExecutable('/bin/sh', '')).toBe('/bin/sh');
    expect(resolveExecutable('/nope/agent', '')).toBeNull();
    expect(hooks.validate(agent)).toEqual({ command: process.execPath });
    expect(() => hooks.validate({ ...agent, command: '/nope/agent' })).toThrow(/no program/);
  });

  it('refuses a state folder that would hold home', () => {
    expect(() => hooks.validate({ ...agent, stateDir: '~' })).toThrow(/own for its state/);
    expect(() => hooks.validate({ ...agent, stateDir: 'relative' })).toThrow(/own for its state/);
  });

  it('checks it under the sandbox: its name and how it signs in', async () => {
    const r = await hooks.check('acp-fake', agent);
    expect(r).toMatchObject({
      ok: true,
      agent: { name: 'fake-acp-agent', version: '1.0.0' },
      protocolVersion: 1,
      problem: null,
    });
    expect(r.authMethods.map((m) => [m.id, m.terminal])).toEqual([
      ['fake-key', false],
      ['fake-login', true],
    ]);
    expect((await hooks.check('acp-x', { ...agent, args: ['/nope.ts'] })).ok).toBe(false);
  });

  it('opens Terminal with the agent’s own sign-in, and only for a terminal method', async () => {
    const r = await hooks.signIn('acp-fake', agent, 'fake-login');
    expect(r.command).toBe(`${process.execPath} ${FAKE_ACP_AGENT} login`);
    expect(opened[0]).toContain(`${FAKE_ACP_AGENT} login`);
    await expect(hooks.signIn('acp-fake', agent, 'fake-key')).rejects.toThrow(
      /doesn’t sign in in a terminal/,
    );
    await expect(hooks.signIn('acp-fake', agent, 'nope')).rejects.toThrow(/no sign-in called/);
  });
});
