/**
 * D23.4: agent state profiles. Each agent provider names its state folder; one helper turns it
 * into the sandbox's `agentState`, with its config, hooks, rules and skills protected. A test per
 * provider, and a real sandbox-exec run proving a fake agent can't write its protected state.
 */
import { SAMPLE_AGENT_STATE } from '@strukt/providers/testing';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentStateFor,
  CLAUDE_AGENT_STATE,
  CLAUDE_STATE_PROTECTED,
  claudeAgentState,
  sandboxAvailable,
  sandboxedCommand,
  sandboxProfile,
} from '../src/sandbox';

describe('agentStateFor', () => {
  it('Claude: the same folders the sandbox has always protected', () => {
    expect(claudeAgentState('/Users/me')).toEqual({
      dirs: ['/Users/me/.claude', '/Users/me/Library/Caches/claude-cli-nodejs', '/Users/me/.cache/claude'],
      files: ['/Users/me/.claude.json'],
      protected: [...CLAUDE_STATE_PROTECTED],
    });
    expect(agentStateFor(CLAUDE_AGENT_STATE, '/Users/me')).toEqual(claudeAgentState('/Users/me'));
    expect(CLAUDE_STATE_PROTECTED).toEqual(expect.arrayContaining(['settings.json', 'hooks', 'skills']));
  });

  it('the sample experimental agent: its folder, or where its own variable moves it', () => {
    expect(agentStateFor(SAMPLE_AGENT_STATE, '/Users/me')).toEqual({
      dirs: ['/Users/me/.sample-agent'],
      files: [],
      protected: ['config.toml', 'hooks', 'rules', 'skills', 'AGENTS.md'],
    });
    expect(
      agentStateFor(SAMPLE_AGENT_STATE, '/Users/me', { SAMPLE_AGENT_HOME: '/Volumes/x/agent' }).dirs,
    ).toEqual(['/Volumes/x/agent']);
  });

  it('refuses a state folder that would make home writable, or isn’t a full path', () => {
    const state = (d: string) => ({ dirs: [d], protected: [] });
    expect(() => agentStateFor(state('~'), '/Users/me')).toThrow(/home folder/);
    expect(() => agentStateFor(state('/'), '/Users/me')).toThrow(/home folder/);
    expect(() => agentStateFor(state('/Users'), '/Users/me')).toThrow(/home folder/);
    expect(() => agentStateFor(state('relative/dir'), '/Users/me')).toThrow(/full path/);
    expect(() =>
      agentStateFor({ ...SAMPLE_AGENT_STATE }, '/Users/me', { SAMPLE_AGENT_HOME: '/Users/me' }),
    ).toThrow(/home folder/);
  });

  it('puts the protected files after the writable folder in the profile', () => {
    const p = sandboxProfile({
      spaceRoot: '/w/space',
      struktHome: '/s',
      home: '/Users/me',
      tempDirs: [],
      agentState: agentStateFor(SAMPLE_AGENT_STATE, '/Users/me'),
    });
    expect(p.indexOf('(subpath "/Users/me/.sample-agent")')).toBeLessThan(
      p.indexOf('(subpath "/Users/me/.sample-agent/config.toml")'),
    );
  });
});

/** A fake agent under the real sandbox (macOS only). */
describe.skipIf(!sandboxAvailable())('a fake agent under sandbox-exec', () => {
  let base: string;
  let home: string;
  let space: string;
  let profile: string;
  let state: string;

  beforeAll(() => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-agent-state-')));
    home = path.join(base, 'home');
    space = path.join(base, 'space');
    state = path.join(home, '.sample-agent');
    for (const d of [
      space,
      path.join(base, 'strukt'),
      path.join(state, 'hooks'),
      path.join(state, 'skills', 'x'),
    ])
      mkdirSync(d, { recursive: true });
    writeFileSync(path.join(state, 'config.toml'), 'sandbox = "on"\n');
    profile = sandboxProfile({
      spaceRoot: space,
      struktHome: path.join(base, 'strukt'),
      home,
      tempDirs: [],
      agentState: agentStateFor(SAMPLE_AGENT_STATE, home),
    });
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  const run = (script: string) => {
    const c = sandboxedCommand(profile, '/bin/sh', ['-c', script]);
    const r = spawnSync(c.command, c.args, { cwd: space, env: { PATH: '/usr/bin:/bin', HOME: home } });
    return r.status === 0;
  };

  it('keeps its sessions and caches in its own folder', () => {
    expect(run(`mkdir -p "${state}/sessions" && echo s > "${state}/sessions/1.jsonl"`)).toBe(true);
  });

  it("can't change its config, hooks, rules, skills or instructions", () => {
    expect(run(`echo 'sandbox = "off"' > "${state}/config.toml"`)).toBe(false);
    expect(run(`echo x > "${state}/hooks/pre.sh"`)).toBe(false);
    expect(run(`mkdir -p "${state}/rules" && echo x > "${state}/rules/allow"`)).toBe(false);
    expect(run(`echo x > "${state}/skills/x/SKILL.md"`)).toBe(false);
    expect(run(`echo x > "${state}/AGENTS.md"`)).toBe(false);
    expect(run(`rm "${state}/config.toml"`)).toBe(false);
    expect(readFileSync(path.join(state, 'config.toml'), 'utf8')).toBe('sandbox = "on"\n');
  });

  it('writes nowhere else in home', () => {
    expect(run(`echo x > "${home}/.zshrc"`)).toBe(false);
  });
});
