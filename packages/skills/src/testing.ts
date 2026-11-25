/**
 * A fake Skills CLI for tests and for running the app offline: it answers find, use, add,
 * remove, check and update the way the real one prints, and writes skills where it would.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { RunResult, SkillsRunner } from './cli';

/** A Skills CLI command the fake answers. */
export type FakeCommand = 'find' | 'use' | 'add' | 'remove' | 'check' | 'update';

export interface FakeSkill {
  source: string;
  name: string;
  description: string;
  installs?: string;
  /** Extra files next to SKILL.md. */
  files?: Record<string, string>;
}

export const FAKE_SKILLS: FakeSkill[] = [
  {
    source: 'example/agent-skills',
    name: 'react-best-practices',
    description: 'Component structure, hooks, accessibility and performance checks for React.',
    installs: '48K installs',
    files: { 'rules/hooks.md': '# Hooks\n' },
  },
  {
    source: 'example/testing-skills',
    name: 'webapp-testing',
    description: 'Drive a local web app with Playwright to test flows and take screenshots.',
    installs: '31K installs',
  },
  {
    source: 'example/email-skills',
    name: 'react-email',
    description: 'Build and preview transactional emails with React Email components.',
    installs: '6.2K installs',
  },
];

const skillMd = (s: FakeSkill) =>
  `---\nname: ${s.name}\ndescription: ${s.description}\n---\n\n# ${s.name}\n\nFollow these steps.\n`;

/** A few agents from the Skills CLI's table (skills@1.7.6 docs/agents.md), for multi-agent installs. */
export const FAKE_AGENT_DIRS: Record<string, { project: string; global: string }> = {
  codex: { project: '.agents/skills', global: '.agents/skills' },
  'kiro-cli': { project: '.kiro/skills', global: '.kiro/skills' },
};

export function fakeSkillsCli(options: {
  skills?: FakeSkill[];
  home: string;
  updates?: string[];
  /** Answers a command with this instead (a crash, a timeout, bad output). */
  failWith?: Partial<Record<FakeCommand, RunResult>>;
}): SkillsRunner & { calls: { args: string[]; cwd: string }[] } {
  const skills = options.skills ?? FAKE_SKILLS;
  const calls: { args: string[]; cwd: string }[] = [];
  const runner: SkillsRunner = async (args, { cwd }) => {
    calls.push({ args: [...args], cwd });
    const [cmd, ...rest] = args;
    const failure = options.failWith?.[cmd as FakeCommand];
    if (failure) return failure;
    const ok = (stdout: string) => ({ stdout, stderr: '', code: 0 });
    if (cmd === 'find') {
      const q = rest.join(' ').toLowerCase();
      const hits = skills.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(q));
      if (!hits.length) return ok(`No skills found for "${q}"\n`);
      return ok(
        'Install with npx skills add <owner/repo@skill>\n\n' +
          hits
            .map(
              (s) => `${s.source}@${s.name} ${s.installs ?? ''}\n└ https://skills.sh/${s.source}/${s.name}\n`,
            )
            .join('\n'),
      );
    }
    const find = (source: string, name: string) => skills.find((s) => s.source === source && s.name === name);
    if (cmd === 'use') {
      const [source, name] = rest[0]!.split('@') as [string, string];
      const s = find(source, name);
      if (!s) return { stdout: '', stderr: `No skill ${name} in ${source}`, code: 1 };
      const root = mkdtempSync(path.join(tmpdir(), 'skills-use-'));
      const dir = path.join(root, s.name);
      write(dir, s);
      return ok(
        `You are being given a Skill to execute for the user's next request.\n\nUse the following SKILL.md as your instructions:\n\n<SKILL.md>\n${skillMd(s)}\n</SKILL.md>\n\nSupporting files for this skill were downloaded to:\n${dir}\n\nWhen the SKILL.md references relative paths, read them from that directory.\n`,
      );
    }
    const global = rest.includes('-g');
    // With one agent (-a claude-code), skills@1.7.6 writes straight into Claude's folder, globally too.
    const base = global ? path.join(options.home, '.claude', 'skills') : path.join(cwd, '.claude', 'skills');
    // Other agents named with -a get their own copy, in their folders from the CLI's agent table.
    const others = rest
      .flatMap((a, i) => (a === '-a' && rest[i + 1] && rest[i + 1] !== 'claude-code' ? [rest[i + 1]!] : []))
      .flatMap((a) => {
        const dir = FAKE_AGENT_DIRS[a];
        return dir ? [global ? path.join(options.home, dir.global) : path.join(cwd, dir.project)] : [];
      });
    if (cmd === 'add') {
      const source = rest[0]!;
      const name = rest[rest.indexOf('--skill') + 1]!;
      const s = find(source, name);
      const json = rest.includes('--json');
      if (!s)
        return json
          ? {
              stdout: JSON.stringify([
                { name, status: 'skipped', reason: 'No matching skill found in source' },
              ]),
              stderr: `No matching skills found for: ${name}`,
              code: 1,
            }
          : { stdout: '', stderr: `No skill ${name} in ${source}`, code: 1 };
      write(path.join(base, s.name), s);
      for (const dir of others) write(path.join(dir, s.name), s);
      if (!global) {
        const lockFile = path.join(cwd, 'skills-lock.json');
        let lock: { version: number; skills: Record<string, unknown> } = { version: 1, skills: {} };
        try {
          lock = JSON.parse(readFileSync(lockFile, 'utf8')) as typeof lock;
        } catch {
          // a new lock
        }
        lock.skills[s.name] = { source: s.source, sourceType: 'github', computedHash: 'fake' };
        writeFileSync(lockFile, JSON.stringify(lock, null, 2) + '\n');
      }
      return ok(
        json
          ? JSON.stringify(
              [{ name: s.name, status: 'installed', source: s.source, path: path.join(base, s.name) }],
              null,
              2,
            )
          : `✓ Installed ${s.name}\n`,
      );
    }
    if (cmd === 'remove') {
      rmSync(path.join(base, rest[0]!), { recursive: true, force: true });
      for (const dir of others) rmSync(path.join(dir, rest[0]!), { recursive: true, force: true });
      if (global)
        rmSync(path.join(options.home, '.agents', 'skills', rest[0]!), { recursive: true, force: true });
      else {
        const lockFile = path.join(cwd, 'skills-lock.json');
        try {
          const lock = JSON.parse(readFileSync(lockFile, 'utf8')) as { skills: Record<string, unknown> };
          delete lock.skills[rest[0]!];
          writeFileSync(lockFile, JSON.stringify(lock, null, 2) + '\n');
        } catch {
          // no lock
        }
      }
      return ok(`✓ Removed ${rest[0]}\n`);
    }
    if (cmd === 'check') {
      const up = options.updates ?? [];
      return {
        stdout: [
          'Checking for skill updates…',
          '',
          ...up.map((n) => `↑ ${n} has an update`),
          ...(up.length
            ? [`${up.length} skill(s) can be updated; run npx skills update to install`]
            : ['✓ All skills are up to date']),
        ].join('\n'),
        stderr: '',
        code: up.length ? 1 : 0,
      };
    }
    if (cmd === 'update') {
      const up = options.updates ?? [];
      return ok(
        [
          'Checking for skill updates…',
          '',
          ...up.map((n) => `  ✓ Updated ${n}`),
          '',
          `✓ Updated ${up.length} skill(s)`,
          '',
        ].join('\n'),
      );
    }
    return { stdout: '', stderr: `Unknown command ${cmd}`, code: 1 };
  };
  return Object.assign(runner, { calls });
}

function write(dir: string, s: FakeSkill) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'SKILL.md'), skillMd(s));
  for (const [rel, text] of Object.entries(s.files ?? {})) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
}
