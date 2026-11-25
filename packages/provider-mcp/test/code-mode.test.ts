import { describe, expect, it, vi } from 'vitest';
import type { CallRecorder, CallStart, ToolPermit } from '@strukt/providers';
import {
  buildCatalog,
  codeModeInstructions,
  codeModeTool,
  codeSandboxAvailable,
  codeSandboxProfile,
  createCodeRunStats,
  describeTarget,
  programRoots,
  runCode,
  schemaType,
  searchTools,
  toIdent,
  type CatalogInput,
} from '../src/code';
import type { McpTool } from '../src/connect';

const tools: McpTool[] = [
  {
    name: 'list_issues',
    description: 'Lists the issues of a team.',
    inputSchema: {
      type: 'object',
      properties: {
        team: { type: 'string', description: 'The team key.' },
        state: { enum: ['open', 'closed'] },
        limit: { type: 'integer' },
      },
      required: ['team'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'create-issue',
    description: 'Creates an issue.',
    inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
  },
];
const servers: CatalogInput[] = [{ id: 'linear', name: 'Linear', tools }];

describe('code mode catalog', () => {
  it('turns names into identifiers and keeps them apart', () => {
    expect(toIdent('list-pull.requests')).toBe('list_pull_requests');
    expect(toIdent('2fa')).toBe('_2fa');
    expect(toIdent('delete')).toBe('delete_');
    expect(toIdent('strukt')).toBe('strukt_');
    const catalog = buildCatalog([
      {
        id: 'a',
        name: 'A',
        tools: [
          { name: 'x-y', description: '', inputSchema: {} },
          { name: 'x_y', description: '', inputSchema: {} },
        ],
      },
    ]);
    expect([...catalog.byPath.keys()]).toEqual(['a.x_y', 'a.x_y_2']);
  });

  it('writes a schema as a type, with optional fields and enums', () => {
    const t = schemaType(tools[0]!.inputSchema);
    expect(t).toContain('team: string;');
    expect(t).toContain('state?: "open" | "closed";');
    expect(t).toContain('limit?: number;');
    expect(t).toContain('/** The team key. */');
    expect(schemaType({ type: 'array', items: { type: 'string' } })).toBe('string[]');
    expect(schemaType({ anyOf: [{ type: 'string' }, { type: 'null' }] })).toBe('string | null');
    expect(schemaType(null)).toBe('unknown');
  });

  it('describes a tool or a whole server, and finds tools by words', () => {
    const catalog = buildCatalog(servers);
    expect(describeTarget(catalog, 'linear.list_issues')).toContain('function linear.list_issues(input: {');
    expect(describeTarget(catalog, 'linear.list_issues')).toContain('Only reads.');
    expect(describeTarget(catalog, 'linear')).toContain('linear.create_issue');
    expect(describeTarget(catalog, 'nope')).toBeNull();
    expect(searchTools(catalog, 'create issue')[0]?.path).toBe('linear.create_issue');
    expect(searchTools(catalog, '')).toEqual([]);
  });

  it('tells the agent each server and its tool names, not their schemas', () => {
    const text = codeModeInstructions(buildCatalog(servers));
    expect(text).toContain('mcp__strukt__run_code');
    expect(text).toContain('- linear (Linear): list_issues, create_issue');
    expect(text).not.toContain('The team key');
    expect(codeModeInstructions(buildCatalog([]))).toBe('');
  });
});

describe('code sandbox profile', () => {
  it('allows only the app bundle for a packaged app', () => {
    expect(
      programRoots(
        '/Applications/Strukt.app/Contents/Frameworks/Strukt Helper.app/Contents/MacOS/Strukt Helper',
      ),
    ).toContain('/Applications/Strukt.app');
  });

  it('closes the network, writes, other programs and your files', () => {
    const p = codeSandboxProfile('/usr/local/bin/node');
    expect(p).toContain('(deny network*)');
    expect(p).toContain('(deny file-write*)');
    expect(p).toContain('(deny process-exec)');
    expect(p).toContain('(deny file-read-data)');
    expect(p).not.toContain('"/Users"');
  });
});

const callOf = (answers: Record<string, unknown>) =>
  vi.fn(async (tool: { tool: string }, args: Record<string, unknown>) => {
    const a = answers[tool.tool];
    return typeof a === 'function' ? (a as (x: unknown) => unknown)(args) : a;
  });

describe('runCode', () => {
  const catalog = buildCatalog(servers);

  it('runs code that calls tools, filters and returns, with console lines', async () => {
    const call = callOf({
      list_issues: (args: unknown) => [
        { id: 'A-1', team: (args as { team: string }).team, open: true },
        { id: 'A-2', open: false },
      ],
    });
    const r = await runCode(
      `const all = await linear.list_issues({ team: 'core' });
       console.log('found', all.length);
       return all.filter((i) => i.open).map((i) => i.id);`,
      { catalog, call, sandbox: false },
    );
    expect(r.outcome).toBe('ok');
    expect(r.value).toBe('["A-1"]');
    expect(r.logs).toBe('found 2\n');
    expect(r.calls).toEqual([expect.objectContaining({ path: 'linear.list_issues', ok: true })]);
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'list_issues' }),
      { team: 'core' },
      expect.anything(),
    );
  });

  it('gives the code a failed call as an error it can catch', async () => {
    const call = vi.fn(async () => {
      throw new Error('Linear said: no such team');
    });
    const r = await runCode(
      `try { await linear.list_issues({ team: 'x' }) } catch (e) { return 'caught: ' + e.message }`,
      { catalog, call, sandbox: false },
    );
    expect(r.value).toBe('"caught: Linear said: no such team"');
    expect(r.calls[0]).toMatchObject({ ok: false, error: 'Linear said: no such team' });
  });

  it('has no require, process, fetch or eval in the code', async () => {
    const r = await runCode(
      `let ev; try { ev = eval('1') } catch (e) { ev = 'blocked' }
       return [typeof require, typeof process, typeof fetch, ev]`,
      { catalog, call: callOf({}), sandbox: false },
    );
    expect(JSON.parse(r.value!)).toEqual(['undefined', 'undefined', 'undefined', 'blocked']);
  });

  it("answers describe and search, and refuses tools that aren't there", async () => {
    const r = await runCode(
      `const d = await strukt.describe('linear.create_issue');
       const s = await strukt.search('issue');
       let missing; try { await strukt.describe('github') } catch (e) { missing = e.message }
       return { d, s: s.length, missing }`,
      { catalog, call: callOf({}), sandbox: false },
    );
    const v = JSON.parse(r.value!);
    expect(v.d).toContain('title: string;');
    expect(v.s).toBe(2);
    expect(v.missing).toContain('no server or tool called github');
  });

  it('stops a loop that never awaits', async () => {
    const r = await runCode('while (true) {}', {
      catalog,
      call: callOf({}),
      sandbox: false,
      limits: { syncTimeoutMs: 200 },
    });
    expect(r.outcome).toBe('error');
    expect(r.error).toContain('timed out');
  });

  // Wide margins, so a busy machine's slower start never reads as the run taking too long.
  it('stops a run past its time, not counting the wait on a card', async () => {
    const slow = await runCode(`await linear.list_issues({ team: 'a' }); return 1`, {
      catalog,
      call: () => new Promise((resolve) => setTimeout(() => resolve([]), 5000)),
      sandbox: false,
      limits: { timeoutMs: 1500 },
    });
    expect(slow.outcome).toBe('timeout');
    const waited = await runCode(`await linear.list_issues({ team: 'a' }); return 1`, {
      catalog,
      call: (_t, _a, ctx) => ctx.waitFor(new Promise((resolve) => setTimeout(() => resolve([]), 2000))),
      sandbox: false,
      limits: { timeoutMs: 1500 },
    });
    expect(waited.outcome).toBe('ok');
    expect(waited.waitMs).toBeGreaterThanOrEqual(1900);
  }, 20_000);

  it('stops when the chat stops', async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 100);
    const r = await runCode(`await linear.list_issues({ team: 'a' })`, {
      catalog,
      call: () => new Promise(() => {}),
      sandbox: false,
      signal: stop.signal,
    });
    expect(r.outcome).toBe('stopped');
  });

  it('cuts a long result and caps calls per run', async () => {
    const long = await runCode(`return 'x'.repeat(5000)`, {
      catalog,
      call: callOf({}),
      sandbox: false,
      limits: { maxResultChars: 100 },
    });
    expect(long.cut).toBe(true);
    expect(long.value).toHaveLength(100);
    const many = await runCode(
      `let n = 0; for (let i = 0; i < 5; i++) { try { await linear.list_issues({ team: 'a' }); n++ } catch {} } return n`,
      { catalog, call: callOf({ list_issues: [] }), sandbox: false, limits: { maxCalls: 3 } },
    );
    expect(many.value).toBe('3');
  });

  it('reports a sandbox that never starts', async () => {
    const r = await runCode('return 1', {
      catalog,
      call: callOf({}),
      sandbox: false,
      execPath: '/nonexistent/node',
    });
    expect(r.outcome).toBe('sandbox_failed');
  });

  it.runIf(codeSandboxAvailable())(
    'runs under the macOS sandbox, with no network and none of your files',
    async () => {
      const r = await runCode(`const out = await linear.list_issues({ team: 'core' }); return out.length`, {
        catalog,
        call: callOf({ list_issues: [1, 2, 3] }),
        sandbox: true,
      });
      expect(r.outcome).toBe('ok');
      expect(r.value).toBe('3');
    },
  );
});

describe('the run_code tool', () => {
  const host = (calls: { server: string; tool: string; args: unknown }[] = []) => ({
    agentServers: () => ({
      linear: { transport: 'http' as const, url: 'https://x', headers: {}, secretHeaders: {} },
    }),
    tools: () => tools,
    get: () => ({ displayName: 'Linear' }) as never,
    call: vi.fn(async (server: string, tool: string, args: Record<string, unknown>) => {
      calls.push({ server, tool, args });
      return { isError: false, text: JSON.stringify({ ok: tool }) };
    }),
  });
  const requirement = (decide: Record<string, 'allow' | 'deny' | 'ask'>, allow = true): ToolPermit => ({
    check: (c) => {
      const d = decide[c.tool] ?? 'deny';
      return d === 'allow' ? { decision: 'allow' } : { decision: d, reason: `${d} ${c.tool}` };
    },
    approve: vi.fn(async () =>
      allow ? { allow: true } : { allow: false, message: 'The user declined it.' },
    ),
    ask: async () => null,
  });
  const recorder = () => {
    const started: CallStart[] = [];
    const ended: string[] = [];
    const rec: CallRecorder = {
      start: (c) => {
        started.push(c);
        return { id: 'c', firstByte: () => {}, end: (e) => ended.push(e.outcome) };
      },
    };
    return { rec, started, ended };
  };

  it('runs reads at once, asks for changes and records each call', async () => {
    const seen: { server: string; tool: string; args: unknown }[] = [];
    const g = requirement({ mcp__linear__list_issues: 'allow', 'mcp__linear__create-issue': 'ask' });
    const { rec, started, ended } = recorder();
    const stats = createCodeRunStats();
    const log = { info: vi.fn(), warn: vi.fn() };
    const tool = codeModeTool({
      host: host(seen),
      requirement: g,
      calls: rec,
      purpose: 'home',
      stats,
      log,
      sandbox: false,
    });
    const out = await tool.run({
      code: `const a = await linear.list_issues({ team: 'core' }); const b = await linear.create_issue({ title: 'T' }); return [a, b]`,
    });
    expect(out.isError).toBeUndefined();
    expect(out.text).toContain('Returned:\n[{"ok":"list_issues"},{"ok":"create-issue"}]');
    expect(out.text).toContain('linear.create_issue ok');
    expect(g.approve).toHaveBeenCalledTimes(1);
    expect(seen.map((s) => s.tool)).toEqual(['list_issues', 'create-issue']);
    expect(started).toEqual([
      expect.objectContaining({ kind: 'mcp', service: 'mcp:linear', name: 'list_issues', purpose: 'home' }),
      expect.objectContaining({ kind: 'mcp', service: 'mcp:linear', name: 'create-issue', purpose: 'home' }),
    ]);
    expect(ended).toEqual(['ok', 'ok']);
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({ part: 'code', code: 'ok', calls: 2 }),
      'code run',
    );
    expect(stats.drain()).toMatchObject({ runs: 1, calls: 2, outcomes: { ok: 1 }, purposes: { home: 1 } });
    expect(stats.drain()).toBeNull();
  });

  it('throws refused calls into the code, and never calls the server for them', async () => {
    const seen: { server: string; tool: string; args: unknown }[] = [];
    const tool = codeModeTool({
      host: host(seen),
      requirement: requirement({ 'mcp__linear__create-issue': 'ask' }, false),
      sandbox: false,
    });
    const out = await tool.run({
      code: `const r = []; for (const f of [() => linear.list_issues({ team: 'a' }), () => linear.create_issue({ title: 'T' })]) { try { await f() } catch (e) { r.push(e.message) } } return r`,
    });
    expect(JSON.parse(out.text.split('Returned:\n')[1]!.split('\n\n')[0]!)).toEqual([
      'linear.list_issues was refused: deny mcp__linear__list_issues',
      'The user declined it.',
    ]);
    expect(out.text).toContain('linear.create_issue refused');
    expect(seen).toEqual([]);
  });

  it('runs only reading tools without a requirement', async () => {
    const seen: { server: string; tool: string; args: unknown }[] = [];
    const tool = codeModeTool({ host: host(seen), sandbox: false });
    const out = await tool.run({
      code: `await linear.list_issues({ team: 'a' }); try { await linear.create_issue({ title: 'T' }) } catch (e) { return e.message }`,
    });
    expect(out.text).toContain("can't ask the user");
    expect(seen.map((s) => s.tool)).toEqual(['list_issues']);
  });

  it('warns when the sandbox fails, so diagnostics see it', async () => {
    const log = { info: vi.fn(), warn: vi.fn() };
    const stats = createCodeRunStats();
    const tool = codeModeTool({
      host: host(),
      sandbox: false,
      log,
      stats,
      spawn: () => {
        throw new Error('spawn EACCES');
      },
    });
    const out = await tool.run({ code: 'return 1' });
    expect(out.isError).toBe(true);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ part: 'code', code: 'sandbox_failed' }),
      'code run failed',
    );
    expect(stats.drain()).toMatchObject({ outcomes: { sandbox_failed: 1 } });
  });

  it('refuses arguments without code', async () => {
    const out = await codeModeTool({ host: host(), sandbox: false }).run({});
    expect(out.isError).toBe(true);
  });
});
