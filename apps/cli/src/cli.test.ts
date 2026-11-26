import { startTestDaemon, type TestDaemon } from '@strukt/api/testing';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { engineStartedNote, main } from './main';
import { fieldOptions, inputFrom } from './options';
import { EXIT, type CliDeps } from './program';

let d: TestDaemon;
let out: string;
let err: string;
let running: boolean;
let started: number;

function deps(): CliDeps {
  return {
    version: '0.0.0-test',
    async connect({ autostart }) {
      if (!running && !autostart) return null;
      running = true;
      return d.client();
    },
    async startDaemon() {
      const wasRunning = running;
      running = true;
      started++;
      return { pid: process.pid, started: !wasRunning };
    },
    out: (t) => void (out += t),
    err: (t) => void (err += t),
    interrupted: () => new Promise(() => {}),
    openTui: async (args) => {
      tuiOpened.push(args);
      return 0;
    },
  };
}
let tuiOpened: string[][] = [];

async function cli(...argv: string[]): Promise<number> {
  out = '';
  err = '';
  return main(argv, deps());
}

beforeEach(async () => {
  d = await startTestDaemon();
  running = true;
  started = 0;
});
afterEach(async () => {
  await d.close();
});

describe('strukt CLI', () => {
  it('opens the terminal dashboard with strukt tui', async () => {
    tuiOpened = [];
    expect(await cli('tui')).toBe(0);
    expect(await cli('tui', 'work')).toBe(0);
    expect(tuiOpened).toEqual([[], ['work']]);
  });

  it('shows the daemon status in words and as JSON', async () => {
    expect(await cli('status')).toBe(0);
    expect(out).toMatch(/^The daemon is running: pid \d+, version 0\.0\.0-test, up 0s/);
    // It names the data folder and the secret store it uses (F-SEC-2).
    expect(out).toContain('Data folder: /tmp/strukt-test-home');
    expect(out).toContain(
      'Secrets: the macOS Keychain, service "Strukt (0123456789ab)" (this data folder\'s own)',
    );
    expect(await cli('status', '--json')).toBe(0);
    expect(JSON.parse(out)).toMatchObject({
      ok: true,
      pid: process.pid,
      secrets: { kind: 'keychain', service: 'Strukt (0123456789ab)' },
    });
  });

  it('says which data folder and secret store an engine it started uses', () => {
    expect(
      engineStartedNote('/tmp/x', { dataDir: '/tmp/x', secrets: { kind: 'memory', reason: 'asked' } }),
    ).toBe('Started the engine for /tmp/x, secrets in memory only, lost when the engine stops.\n');
  });

  it('checks requirements with strukt doctor, and still answers to setup check', async () => {
    expect(await cli('doctor')).toBe(0);
    expect(out).toMatch(/^[✓!✗] git/m);
    // The programs MCP servers run with are on the same list.
    expect(out).toMatch(/^[✓!] npx/m);
    expect(out).toMatch(/^[✓!] uvx/m);
    expect(out).toMatch(/Everything Strukt needs is here|Strukt needs the marked lines fixed/);
    const doctor = out;
    expect(await cli('setup', 'check')).toBe(0);
    expect(out).toBe(doctor);
    // Help names the current command and describes every group.
    expect(await cli('--help')).toBe(0);
    expect(out).toContain('doctor');
    expect(out).not.toMatch(/ commands\.$/m);
  });

  it("says so when the daemon isn't running, without starting one", async () => {
    running = false;
    expect(await cli('status')).toBe(EXIT.notRunning);
    expect(err).toContain("The daemon isn't running");
    expect(await cli('daemon', 'stop')).toBe(EXIT.notRunning);
    expect(running).toBe(false);
  });

  it('starts the daemon for other commands and on daemon start', async () => {
    running = false;
    expect(await cli('daemon', 'start')).toBe(0);
    expect(out).toBe(`Started the daemon (pid ${process.pid}).\n`);
    expect(await cli('daemon', 'start')).toBe(0);
    expect(out).toContain('already running');
    expect(started).toBe(2);
  });

  it('adds a brief and lists the queue', async () => {
    const project = d.core.projects.create({ repoPath: '/code/web', name: 'web' });
    expect(
      await cli(
        'queue',
        'add-brief',
        '--title',
        'Dark mode',
        '--project-id',
        project.id,
        '--run-mode',
        'fast',
      ),
    ).toBe(0);
    expect(out).toMatch(/^Added "Dark mode" to the queue \(que_\w+\)\.\n$/);
    expect(
      await cli('queue', 'add-brief', '--title', 'Later', '--project-id', project.id, '--save-for-later'),
    ).toBe(0);
    expect(out).toContain('to Todo');

    expect(await cli('queue', 'list')).toBe(0);
    const lines = out.trim().split('\n');
    expect(lines[0]).toMatch(/^ID\s+TITLE\s+KIND\s+STATUS\s+PROJECTID$/);
    expect(lines[1]).toMatch(/Dark mode\s+brief\s+queued/);
    expect(lines[2]).toMatch(/Later\s+brief\s+todo/);

    expect(await cli('queue', 'list', '--status', 'todo', '--json')).toBe(0);
    expect((JSON.parse(out) as { title: string }[]).map((q) => q.title)).toEqual(['Later']);
    expect(d.core.queue.list()[0]?.runMode).toBe('fast');
  });

  it('looks at a repo and adds its projects, with paths relative to where you are', async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-cli-')));
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
      writeFileSync(join(repo, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
      mkdirSync(join(repo, 'apps/web'), { recursive: true });
      writeFileSync(
        join(repo, 'apps/web/package.json'),
        JSON.stringify({ name: 'web', scripts: { dev: 'vite' } }),
      );
      mkdirSync(join(repo, 'apps/kit'), { recursive: true });
      writeFileSync(
        join(repo, 'apps/kit/package.json'),
        JSON.stringify({ name: 'kit', scripts: { build: 'tsc' } }),
      );
      const name = repo.split('/').pop()!;
      expect(await cli('projects', 'inspect', '--path', relative(process.cwd(), repo))).toBe(0);
      expect(out).toContain(`${name} (${repo}): monorepo, npm, default branch main.`);
      expect(out).toMatch(/web\s+apps\/web\s+no/);
      // A folder left out says why and how to add it anyway.
      expect(out).toContain('Left out:\n  apps/kit: No dev, start or serve script');
      expect(out).toContain(
        `strukt projects add --repo-path ${repo} --projects '[{"appPath":"apps/kit","name":"kit"}]'`,
      );
      expect(await cli('projects', 'add', '--repo-path', repo)).toBe(0);
      expect(out).toBe(`Added 2 projects: web, ${name} (whole repo).\n`);
      expect(await cli('projects', 'add', '--repo-path', repo)).toBe(EXIT.failed);
      expect(err).toContain('already added');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('changes settings, parsing values as JSON when they are JSON', async () => {
    expect(await cli('settings', 'set', '--key', 'queue.slots.ceiling', '--value', '6')).toBe(0);
    expect(out).toMatch(/queue\.slots\.ceiling\s+6/);
    expect(await cli('settings', 'set', '--key', 'prompts.space', '--value', 'Solarized')).toBe(0);
    expect(d.core.settings.get()['prompts.space']).toBe('Solarized');
  });

  it('turns pacing off and on, and flags a space as priority (ADR 0038)', async () => {
    expect(await cli('governor', 'set-pacing', '--no-on')).toBe(0);
    expect(d.core.settings.get()['memory.pacing']).toBe(false);
    expect(await cli('governor', 'set-pacing', '--on')).toBe(0);
    expect(d.core.settings.get()['memory.pacing']).toBe(true);
    const projectId = d.core.projects.create({ repoPath: tmpdir(), name: 'web' }).id;
    const spaceId = d.core.spaces.create({ projectId, title: 'Hot fix', branch: 'fix', base: 'main' }).id;
    expect(await cli('spaces', 'set-priority', '--space-id', spaceId, '--priority')).toBe(0);
    expect(d.core.spaces.get(spaceId).priority).toBe(true);
    expect(await cli('spaces', 'set-priority', '--space-id', spaceId, '--no-priority')).toBe(0);
    expect(d.core.spaces.get(spaceId).priority).toBe(false);
  });

  it('explains bad input and failures with exit codes', async () => {
    expect(await cli('settings', 'set', '--key', 'queue.slots.ceiling', '--value', '60')).toBe(EXIT.invalid);
    expect(err).toContain("queue.slots.ceiling can't be 60");

    expect(await cli('queue', 'add-brief', '--title', 'x', '--project-id', 'nope')).toBe(EXIT.failed);
    expect(err).toBe('No project with id nope.\n');

    expect(await cli('queue', 'add-brief', '--title', 'x', '--project-id', 'nope', '--json')).toBe(
      EXIT.failed,
    );
    expect(JSON.parse(err)).toEqual({ error: { code: 'NOT_FOUND', message: 'No project with id nope.' } });

    expect(await cli('queue', 'add-brief', '--project-id', 'p')).not.toBe(0);
    expect(err).toContain("required option '--title <text>' not specified");

    expect(await cli('search', '--text', 'x', '--limit', 'many')).toBe(EXIT.invalid);
    expect(err).toContain('--limit needs a number');

    expect(await cli('events', 'watch', '--count', 'lots')).toBe(EXIT.invalid);
    expect(err).toContain('--count takes a whole number');
    expect(await cli('spaces', 'list', '--input', '[1,2]')).toBe(EXIT.invalid);
    expect(err).toContain('--input takes a JSON object');
  });

  it('streams events', async () => {
    d.core.events.append({ type: 'one', subjectType: 'space', subjectId: 's1' });
    d.core.events.append({ type: 'two', data: { n: 2 } });
    expect(await cli('events', 'watch', '--after-seq', '0', '--count', '2')).toBe(0);
    const lines = out.trim().split('\n');
    expect(lines[0]).toMatch(/^\d\d:\d\d:\d\d {2}#1 {2}one space:s1$/);
    expect(lines[1]).toMatch(/#2 {2}two n=2$/);

    expect(await cli('events', 'watch', '--after-seq', '1', '--count', '1', '--json')).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ seq: 2, type: 'two' });
  });
});

describe('options from input schemas', () => {
  const schema = z
    .object({
      title: z.string(),
      count: z.number().default(1),
      flag: z.boolean().default(false),
      mode: z.enum(['a', 'b']).optional(),
      tags: z.array(z.string()).optional(),
      deps: z.array(z.object({ id: z.string() })).default([]),
      value: z.unknown(),
    })
    .default({ title: '', count: 1, flag: false, deps: [], value: null });

  it('maps each field to a typed flag', () => {
    const fields = fieldOptions(schema);
    expect(fields.map((f) => f.option.flags)).toEqual([
      '--title <text>',
      '--count <number>',
      '--flag',
      '--mode <value>',
      '--tags <values...>',
      '--deps <json>',
      '--value <value>',
    ]);
    expect(fields.find((f) => f.key === 'title')?.option.mandatory).toBe(true);
    expect(fields.find((f) => f.key === 'count')?.option.mandatory).toBe(false);
    expect(fields.find((f) => f.key === 'mode')?.option.argChoices).toEqual(['a', 'b']);
  });

  it('builds input from options and --input', () => {
    const fields = fieldOptions(schema);
    expect(
      inputFrom(fields, {
        title: 't',
        count: '3',
        deps: '[{"id":"x"}]',
        value: 'text',
        input: '{"extra":1}',
      }),
    ).toEqual({ extra: 1, title: 't', count: 3, deps: [{ id: 'x' }], value: 'text' });
    expect(() => inputFrom(fields, { deps: '[oops' })).toThrow(/--deps needs JSON/);
    expect(inputFrom([], {})).toBeUndefined();
  });

  it('sends null for --no-<name> on a field that takes null', async () => {
    const fields = fieldOptions(z.object({ id: z.string(), assignee: z.string().min(1).nullable() }));
    const assignee = fields.find((f) => f.key === 'assignee')!;
    expect(assignee.none?.flags).toBe('--no-assignee');
    expect(fields.find((f) => f.key === 'id')!.none).toBeUndefined();
    const { Command } = await import('commander');
    const parse = (args: string[]) => {
      const cmd = new Command().exitOverride();
      for (const f of fields) {
        cmd.addOption(f.option);
        if (f.none) cmd.addOption(f.none);
      }
      cmd.parse(args, { from: 'user' });
      return inputFrom(fields, cmd.opts());
    };
    expect(parse(['--id', 'x', '--no-assignee'])).toEqual({ id: 'x', assignee: null });
    expect(parse(['--id', 'x', '--assignee', 'me'])).toEqual({ id: 'x', assignee: 'me' });
  });

  it('takes --<name> or --no-<name> for a yes-or-no field, required or not', async () => {
    const fields = fieldOptions(z.object({ on: z.boolean(), quiet: z.boolean().optional() }));
    const on = fields.find((f) => f.key === 'on')!;
    expect([on.option.flags, on.none?.flags, on.option.mandatory]).toEqual(['--on', '--no-on', false]);
    const { Command } = await import('commander');
    const parse = (args: string[]) => {
      const cmd = new Command().exitOverride();
      for (const f of fields) {
        cmd.addOption(f.option);
        if (f.none) cmd.addOption(f.none);
      }
      cmd.parse(args, { from: 'user' });
      return inputFrom(fields, cmd.opts());
    };
    expect(parse(['--no-on', '--quiet'])).toEqual({ on: false, quiet: true });
    expect(parse(['--on', '--no-quiet'])).toEqual({ on: true, quiet: false });
  });
});
