import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claudeAccountState, sandboxAvailable, sandboxedCommand, sandboxProfile } from '../src/sandbox';

// D22.3: each Claude account keeps its Claude Code state in a folder of its own inside Strukt's
// data folder. A session of one account reads and writes its own folder only: never another
// account's, never the main account's ~/.claude, never the rest of the data folder.

let base: string;
let home: string;
let strukt: string;
let space: string;
let work: string;
let personal: string;

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-accounts-')));
  home = path.join(base, 'home');
  strukt = path.join(base, 'strukt');
  space = path.join(base, 'spaces', 'feat-a');
  work = path.join(strukt, 'agents', 'claude', 'work');
  personal = path.join(strukt, 'agents', 'claude', 'personal');
  for (const d of [path.join(home, '.claude'), space, work, personal]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(work, 'session.jsonl'), 'work\n');
  writeFileSync(path.join(personal, 'session.jsonl'), 'personal\n');
  writeFileSync(path.join(home, '.claude', 'session.jsonl'), 'main\n');
  writeFileSync(path.join(strukt, 'strukt.db'), 'db\n');
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('a Claude account’s sandbox profile', () => {
  it('gives its own folder back inside the data folder, with its settings and hooks protected', () => {
    const profile = sandboxProfile({
      spaceRoot: space,
      struktHome: strukt,
      home,
      agentState: claudeAccountState(home, work),
    });
    const lines = profile.split('\n');
    const deny = lines.findIndex((l) => l.startsWith('(deny file-read* file-write*') && l.includes(strukt));
    const back = lines.findIndex((l) => l.startsWith('(allow file-read* file-write*') && l.includes(work));
    expect(deny).toBeGreaterThan(-1);
    expect(back).toBeGreaterThan(deny);
    expect(lines[deny]).toContain(path.join(home, '.claude'));
    expect(profile).not.toContain(personal);
    expect(
      lines
        .slice(back)
        .some((l) => l.startsWith('(deny file-write*') && l.includes(path.join(work, 'hooks'))),
    ).toBe(true);
  });
});

/** Real commands under sandbox-exec, as a session of the Work account runs them. macOS only. */
describe.skipIf(!sandboxAvailable())('a Claude account’s session under the real sandbox', () => {
  const run = (script: string) => {
    const profile = sandboxProfile({
      spaceRoot: space,
      struktHome: strukt,
      home,
      agentState: claudeAccountState(home, work),
    });
    const c = sandboxedCommand(profile, '/bin/sh', ['-c', script]);
    return spawnSync(c.command, c.args, {
      cwd: space,
      env: { PATH: '/usr/bin:/bin', HOME: home },
      encoding: 'utf8',
    });
  };

  it('reads and writes its own folder', () => {
    expect(run(`cat ${work}/session.jsonl`).stdout).toBe('work\n');
    expect(run(`mkdir -p ${work}/projects && echo x > ${work}/projects/a.jsonl`).status).toBe(0);
    expect(readFileSync(path.join(work, 'projects', 'a.jsonl'), 'utf8')).toBe('x\n');
  });

  it('can’t read another account’s folder, the main account’s or the rest of the data folder', () => {
    for (const file of [
      `${personal}/session.jsonl`,
      `${home}/.claude/session.jsonl`,
      `${strukt}/strukt.db`,
    ]) {
      const r = run(`cat ${file}`);
      expect(r.status, file).not.toBe(0);
      expect(r.stdout, file).toBe('');
    }
  });

  it('can’t change its own settings or hooks', () => {
    expect(run(`echo '{}' > ${work}/settings.json`).status).not.toBe(0);
    expect(run(`mkdir -p ${work}/hooks && echo x > ${work}/hooks/h.sh`).status).not.toBe(0);
  });
});
