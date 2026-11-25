import { listProcedures } from '@strukt/api';
import { mcpPublisherLine } from '@strukt/shared';
import { startTestDaemon, type TestDaemon } from '@strukt/api/testing';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatEvent, formatResult, mcpStateRow } from './format';
import { main } from './main';
import { fieldOptions } from './options';
import type { CliDeps } from './program';

// F-COP-5: no command's text mode prints a JSON object or array. Every query command runs here
// against a test engine with a project in it, and its text is checked and kept as a snapshot,
// one per command group. `--json` is checked to still print JSON.

/** A line that is JSON: an object or array dumped as is. */
const JSON_LIKE = /(^|\s)(\{"|\[\{|\["|\[\]|\{\})/;

function expectNoJson(text: string, what: string) {
  for (const line of text.split('\n')) expect(line, `${what}: ${line}`).not.toMatch(JSON_LIKE);
}

let d: TestDaemon;
let repo: string;
let ids: Record<string, string> = {};

function deps(sink: { out: string; err: string }): CliDeps {
  return {
    version: '0.0.0-test',
    connect: async () => d.client(),
    startDaemon: async () => ({ pid: 1, started: false }),
    out: (t) => void (sink.out += t),
    err: (t) => void (sink.err += t),
    interrupted: () => new Promise(() => {}),
  };
}

async function run(...argv: string[]) {
  const sink = { out: '', err: '' };
  const code = await main(argv, deps(sink));
  return { code, ...sink };
}

/** Paths, ids, times and counts that change from run to run. */
function stable(text: string): string {
  let t = text
    .replaceAll(repo, '<repo>')
    .replaceAll(basename(repo), '<repo-name>')
    .replaceAll(realpathSync(tmpdir()), '<tmp>');
  for (const [name, id] of Object.entries(ids)) t = t.replaceAll(id, `<${name}>`);
  return t
    .replace(/\b[a-z]{2,5}_[0-9a-z]{12,}\b/g, '<id>')
    .replace(/\b[0-9a-f]{40}\b/g, '<sha>')
    .replace(/#[0-9a-f]{6}\b/g, '<color>')
    .replace(/\b\d{4}-\d{2}-\d{2}T[\d:.]+Z\b/g, '<time>')
    .replace(/\b1[6-9]\d{11}\b/g, '<time>')
    .replace(/\b\d+(\.\d+)?\b/g, 'N')
    .replace(/ +$/gm, '');
}

beforeAll(async () => {
  d = await startTestDaemon();
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-text-')));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'shop', scripts: { dev: 'vite' } }));
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=T', 'commit', '-qm', 'init'], {
    cwd: repo,
  });
  const added = await run('projects', 'add', '--repo-path', repo, '--json');
  const project = (JSON.parse(added.out) as { id: string }[])[0]!;
  const brief = await run(
    'queue',
    'add-brief',
    '--title',
    'Fix the cart',
    '--project-id',
    project.id,
    '--json',
  );
  ids = { project: project.id, brief: (JSON.parse(brief.out) as { id: string }).id };
  // The test engine sets up no worktrees: the space is the repo folder itself.
  ids.space = d.core.spaces.create({
    projectId: project.id,
    title: 'Cart totals',
    branch: 'cart-totals',
    base: 'main',
    worktreePath: repo,
  }).id;
});

afterAll(async () => {
  await d?.close();
  rmSync(repo, { recursive: true, force: true });
});

/** Options for the fields a query takes that the test engine has a value for. */
function argsFor(proc: (typeof queries)[number]): string[] {
  const known: Record<string, string | undefined> = {
    projectId: ids.project,
    spaceId: ids.space,
    repoPath: repo,
    path: repo,
    text: 'cart',
  };
  return fieldOptions(proc.input).flatMap((f) => (known[f.key] ? [f.flag, known[f.key]!] : []));
}

/** Reads your own Claude CLI's sign-in: never run from a test. */
const NOT_RUN = new Set(['setup.claudeCli']);
/** Their text depends on this Mac (tools, sign-ins, folders, uptime): checked, not kept. */
const NOT_KEPT = new Set(['health', 'setup.requirements', 'setup.state']);

const queries = listProcedures().filter((p) => p.kind === 'query' && p.meta?.cli && !NOT_RUN.has(p.path));
const groups = [...new Set(queries.map((p) => p.meta!.cli!.split(' ')[0]!))].sort();

describe('text output of every command group', () => {
  // A query can time out when the whole workspace's tests run at once, and then drops out of the
  // snapshot: run the group again rather than fail on load.
  it.each(groups)('%s prints words and tables, never JSON', { retry: 2, timeout: 60_000 }, async (group) => {
    const shown: string[] = [];
    for (const p of queries.filter((q) => q.meta!.cli!.split(' ')[0] === group)) {
      const words = p.meta!.cli!.split(' ');
      const args = argsFor(p);
      const text = await run(...words, ...args);
      // A query that needs more than the test engine has fails on its input: not about output.
      if (text.code !== 0) continue;
      expectNoJson(text.out, `strukt ${p.meta!.cli}`);
      if (!NOT_KEPT.has(p.path)) shown.push(`$ strukt ${p.meta!.cli}\n${stable(text.out)}`);
      const json = await run(...words, ...args, '--json');
      expect(json.code).toBe(0);
      expect(() => JSON.parse(json.out) as unknown).not.toThrow();
    }
    expect(shown.join('\n')).toMatchSnapshot();
  });
});

describe('the text formatter', () => {
  it('lists outside callers as a table, and says when there are none', () => {
    const text = formatResult('outside.callers', [
      {
        agent: 'Editor agent',
        calls: 3,
        asked: 1,
        lastAt: Date.UTC(2026, 10, 23, 9),
        lastTool: 'spaces_list',
      },
      { agent: null, calls: 1, asked: 0, lastAt: Date.UTC(2026, 10, 22, 9), lastTool: 'ai_timeline' },
    ]);
    expectNoJson(text, 'mcp-server callers');
    expect(text.split('\n')[0]).toMatch(/^AGENT\s+CALLS\s+ASKED\s+LAST$/);
    expect(text).toContain('No name given');
    expect(text).toContain('spaces_list, ');
    expect(formatResult('outside.callers', [])).toBe('No outside agent has called yet.');
  });

  it('leads a table with what names each row when no usual column does', () => {
    const text = formatResult('any.thing', [
      { login: 'ianw', kind: 'user' },
      { login: 'acme', kind: 'org' },
    ]);
    expect(text.split('\n')[0]).toMatch(/^LOGIN\s+KIND$/);
    expect(text).toContain('acme');
  });

  it('reads nested records and lists as lines, never JSON', () => {
    const nested = {
      project: { id: 'p1', name: 'shop', environments: [{ name: 'Main', base: 'main' }] },
      steps: [
        { id: 's1', status: 'done', detail: { tool: 'Bash', input: { command: 'ls' } } },
        { id: 's2', status: 'running', tags: ['a', 'b'] },
      ],
      empty: [],
      counts: { open: 2, closed: 0 },
      nothing: null,
    };
    const text = formatResult('any.thing', nested);
    expectNoJson(text, 'nested');
    expect(text).toMatchInlineSnapshot(`
      "project
        id            p1
        name          shop
        environments
          NAME
          Main
      steps
        ID  STATUS
        s1  done
        s2  running
      empty    none
      counts
        open    2
        closed  0
      nothing"
    `);
    expectNoJson(formatResult('any.list', [{ a: { b: [1, 2] } }, { a: { c: 'x' } }]), 'list');
    expectNoJson(formatResult('any.scalars', ['one', 'two']), 'scalars');
    expectNoJson(formatResult('any.lists', [[1, 2], [3]]), 'lists');
  });

  it('numbers inbox options the way inbox answer --choice takes them', () => {
    const text = formatResult('inbox.list', [
      {
        id: 'crd_1',
        kind: 'question',
        title: 'Which name?',
        blocking: true,
        state: 'open',
        options: [{ label: 'greet' }, { label: 'hello' }],
        recommended: 1,
      },
      {
        id: 'crd_2',
        kind: 'approval',
        title: 'Run this command?',
        blocking: true,
        state: 'open',
        options: [],
      },
    ]);
    expectNoJson(text, 'inbox');
    expect(text).toContain('    0  greet\n    1  hello (recommended)\ncrd_2');
    expect(text).toContain('--choice <number>');
  });

  it('shows event data as key=value pairs', () => {
    const line = formatEvent({
      seq: 4,
      at: Date.UTC(2026, 10, 8, 12, 0, 0),
      type: 'space.status',
      subjectType: 'space',
      subjectId: 's1',
      data: { from: 'working', to: 'review', files: ['a.ts'], meta: { by: 'agent' } },
    });
    expect(line).toBe('12:00:00  #4  space.status space:s1 from=working to=review files=a.ts meta=1 field');
  });

  it('reads the commands the product review named as lines and tables', () => {
    const timeline = formatResult('ai.timeline', {
      entries: [
        { seq: 1, kind: 'user', text: 'Fix the cart total\nIt rounds wrong.' },
        { seq: 2, kind: 'tool_use', text: 'Bash: pnpm test', data: { input: { command: 'pnpm test' } } },
        { seq: 3, kind: 'assistant', text: 'Fixed: totals round once, at the end.' },
      ],
      lastSeq: 3,
      live: { status: 'idle', context: { used: 1200, window: 200000 } },
    });
    expectNoJson(timeline, 'ai timeline');
    expect(timeline).toMatchInlineSnapshot(`
      "#1  user  Fix the cart total
      #2  tool_use  Bash: pnpm test
      #3  assistant  Fixed: totals round once, at the end.

      lastSeq  3
      live
        status   idle
        context
          used    1200
          window  200000"
    `);

    const server = {
      enabled: true,
      oauth: true,
      needsMapping: false,
      tools: ['search'],
      error: null,
      displayName: 'Docs',
      transport: 'http' as const,
      scope: 'app',
    };
    const project = formatResult('mcp.forProject', {
      servers: [
        { ...server, id: 'docs', status: 'connected', from: 'app', off: false, repoState: 'ok' },
        {
          ...server,
          id: 'cms',
          displayName: 'CMS',
          status: 'needs_auth',
          from: 'repo',
          off: false,
          repoState: 'changed',
        },
        {
          ...server,
          id: 'old',
          displayName: 'Old',
          status: 'connected',
          from: 'project',
          off: true,
          repoState: 'ok',
        },
      ],
      pending: [
        {
          key: 'errors',
          displayName: 'Errors',
          reason: 'new',
          secrets: ['ERRORS_TOKEN'],
          hash: 'a1b2c3',
          oauth: false,
          preview: { command: 'npx -y errors-mcp@2.0.0' },
        },
      ],
      problems: [{ key: 'bad', reason: 'It has no command or URL.' }],
      fileError: null,
    });
    expectNoJson(project, 'mcp project');
    expect(project).toMatchInlineSnapshot(`
      "ID    NAME  FROM     STATE                 REASON
      docs  Docs  app      Connected             1 tool.
      cms   CMS   repo     Changed in the repo   Its entry in the repo's .strukt/mcp.json changed since you confirmed it. Nothing uses it until you look at the change.
      old   Old   project  Off for this project  This project turned it off for itself.
      Waiting for you: Errors, new in the repo
        key    errors
        runs   npx -y errors-mcp@2.0.0
        needs  ERRORS_TOKEN
        hash   a1b2c3
      Problem in .strukt/mcp.json, bad: It has no command or URL."
    `);

    const reviews = formatResult('codeReview.list', {
      items: [
        {
          id: 'cr1',
          title: 'Add checkout',
          repo: 'shop',
          author: { login: 'sam' },
          labels: ['ui'],
          status: 'waiting',
        },
      ],
      hiddenCount: 0,
      hosts: [{ id: 'github', name: 'GitHub' }],
    });
    expectNoJson(reviews, 'code-review list');
    expect(reviews).toMatchInlineSnapshot(`
      "items
        ID   TITLE         STATUS
        cr1  Add checkout  waiting
      hiddenCount  0
      hosts
        ID      NAME
        github  GitHub"
    `);
  });

  it('gives each MCP server the reason for its state, in the words every screen uses', () => {
    const base = {
      id: 'docs',
      displayName: 'Docs',
      transport: 'http' as const,
      scope: 'app',
      enabled: true,
      oauth: false,
      needsMapping: false,
      tools: ['a', 'b'],
      error: null,
    };
    expect(mcpStateRow({ ...base, status: 'connected' })).toEqual({ state: 'Connected', reason: '2 tools.' });
    expect(mcpStateRow({ ...base, status: 'connected', needsMapping: true }).reason).toContain(
      'Map its tools',
    );
    expect(mcpStateRow({ ...base, status: 'failed', error: 'spawn npx ENOENT' })).toEqual({
      state: 'Not answering',
      reason: 'spawn npx ENOENT',
    });
    expect(mcpStateRow({ ...base, status: 'needs_auth', oauth: true }).state).toBe('Needs a sign-in');
    expect(mcpStateRow({ ...base, status: 'unchecked' }).state).toBe('Not checked yet');
    expect(mcpStateRow({ ...base, status: 'connected', enabled: false }).state).toBe('Turned off');
    const text = formatResult('mcp.list', [{ ...base, status: 'failed', error: 'HTTP 502 from the server' }]);
    expect(text).toBe(
      'ID    NAME  SCOPE  STATE          REASON\ndocs  Docs  app    Not answering  HTTP 502 from the server',
    );
  });

  it('says who publishes a server before you connect, in the connect dialog’s words', () => {
    const preview = formatResult('mcp.preview', {
      id: 'neon',
      displayName: 'Neon',
      transport: 'http',
      command: 'https://mcp.neon.tech/mcp',
      env: [],
      runs: 'Connects to mcp.neon.tech over HTTP.',
      warnings: [],
      taken: false,
      publisher: mcpPublisherLine(
        { official: true, service: 'Neon', publisher: 'Neon', gateway: false, basis: 'known' },
        'https://github.com/neondatabase/mcp-server-neon',
      ),
    });
    expectNoJson(preview, 'mcp preview');
    expect(preview.split('\n')[0]).toBe(
      'Published by Neon itself. Source: github.com/neondatabase/mcp-server-neon',
    );
    expect(preview).not.toContain('publisher');

    const origin = (service: string | null, publisher: string) => ({
      official: false,
      service,
      publisher,
      gateway: false,
      basis: 'registry' as const,
    });
    const search = formatResult('mcp.search', {
      servers: [
        {
          name: 'io.github.someone/neon',
          title: 'Neon',
          repository: 'https://github.com/someone/neon',
          installs: [{ label: 'Remote', command: 'https://mcp.neon.tech/mcp' }],
          origin: origin('Neon', 'someone on GitHub'),
        },
        {
          name: 'io.usefulapi/neon-crm',
          title: 'Neon CRM MCP by usefulapi',
          repository: null,
          installs: [],
          origin: origin(null, 'usefulapi.io'),
        },
      ],
      nextCursor: null,
    });
    expect(search).toBe(
      [
        'io.github.someone/neon  Neon',
        '  Runs through someone on GitHub, not Neon. Check its repository before you connect: github.com/someone/neon',
        '  Remote: https://mcp.neon.tech/mcp',
        'io.usefulapi/neon-crm  Neon CRM MCP by usefulapi',
        '  Published by usefulapi.io. It lists no repository, so check who publishes it before you connect.',
      ].join('\n'),
    );
  });
});
