import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { HostTool, HostToolSet, ToolCall, ToolPermit } from '../src/agent';
import {
  hostEndpointHandover,
  serveHostTools,
  serveSessionHostTools,
  shimCommand,
  type HostEndpoint,
} from '../src/host-endpoint';
import { messagesIn, runShim } from '../src/host-endpoint/shim';

const root = mkdtempSync(path.join(tmpdir(), 'he-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const open: HostEndpoint[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((e) => e.close()));
});

/** Tools shaped like Home's: a read that runs, and a confirm that only makes a card. */
function homeLikeTools(cards: string[], rejected: string[] = []): HostToolSet {
  const read: HostTool = {
    name: 'projects_list',
    description: 'Lists projects.',
    input: z.object({}).strict(),
    readOnly: true,
    run: async () => ({ text: JSON.stringify([{ id: 'p1', name: 'harbor' }]) }),
  };
  const confirm: HostTool = {
    name: 'queue_addBrief',
    description: 'Adds a brief to the queue.',
    input: z.object({ title: z.string().min(1) }).strict(),
    readOnly: false,
    run: async (args) => {
      const parsed = z.object({ title: z.string().min(1) }).safeParse(args);
      if (!parsed.success) return { text: 'Give `title`.', isError: true };
      cards.push(parsed.data.title);
      return { text: 'Asked the user to confirm. Nothing ran yet.' };
    },
  };
  return { server: 'strukt', tools: [read, confirm], onRejected: (r) => rejected.push(r.reason) };
}

const allowAll: ToolPermit = {
  check: () => ({ decision: 'allow' }),
  approve: async () => ({ allow: true }),
  ask: async () => null,
};

async function serve(set: HostToolSet, requirement: ToolPermit = allowAll, localhost = false) {
  const e = await serveHostTools({ tools: set, requirement, root, localhost });
  open.push(e);
  return e;
}

/** A raw POST to the endpoint over its socket. */
function post(socketPath: string, body: unknown, token?: string) {
  return new Promise<{ status: number; body: string; auth: string | undefined }>((resolve, reject) => {
    const text = JSON.stringify(body);
    const req = request(
      {
        socketPath,
        path: '/mcp',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let b = '';
        res.setEncoding('utf8').on('data', (c: string) => (b += c));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: b, auth: res.headers['www-authenticate'] as string }),
        );
      },
    );
    req.on('error', reject);
    req.end(text);
  });
}

const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
};

async function stdioClient(e: HostEndpoint) {
  const { stdio } = hostEndpointHandover(e);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({ command: stdio.command, args: stdio.args, env: stdio.env, stderr: 'pipe' }),
  );
  return client;
}

const textOf = (r: object) =>
  (((r as { content?: unknown }).content as { type: string; text?: string }[] | undefined) ?? [])
    .map((c) => c.text ?? '')
    .join('');

describe('the per-session endpoint (D23.1, D23.2)', () => {
  it('listens on a socket in its own folder, only you can open, and closes with the session', async () => {
    const e = await serve(homeLikeTools([]));
    expect(path.dirname(e.socketPath)).toBe(e.dir);
    expect(statSync(e.dir).mode & 0o777).toBe(0o700);
    expect(statSync(e.socketPath).mode & 0o777).toBe(0o600);
    expect(e.url).toBeNull();
    expect(e.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await e.close();
    expect(e.closed).toBe(true);
    expect(existsSync(e.dir)).toBe(false);
    await expect(post(e.socketPath, initialize, e.token)).rejects.toThrow();
  });

  it('gives each session its own token', async () => {
    const a = await serve(homeLikeTools([]));
    const b = await serve(homeLikeTools([]));
    expect(a.token).not.toBe(b.token);
    expect(a.socketPath).not.toBe(b.socketPath);
  });

  it('answers 401 and records it for no token, a wrong one or another session’s', async () => {
    const rejected: string[] = [];
    const e = await serve(homeLikeTools([], rejected));
    const other = await serve(homeLikeTools([]));
    const none = await post(e.socketPath, initialize);
    expect(none.status).toBe(401);
    expect(none.auth).toBe('Bearer');
    expect((await post(e.socketPath, initialize, 'nope')).status).toBe(401);
    expect((await post(e.socketPath, initialize, other.token)).status).toBe(401);
    expect(rejected).toEqual(['missing', 'wrong', 'wrong']);
    // The right token gets an MCP answer.
    const ok = await post(e.socketPath, initialize, e.token);
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body).result.serverInfo.name).toBe('strukt');
  });

  it('serves the session’s tools to an MCP client over localhost too, with the token as a header', async () => {
    const cards: string[] = [];
    const e = await serve(homeLikeTools(cards), allowAll, true);
    expect(e.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const { http } = hostEndpointHandover(e);
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(http!.url), { requestInit: { headers: http!.headers } }),
    );
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['projects_list', 'queue_addBrief']);
    expect(tools[1]!.inputSchema).toMatchObject({
      type: 'object',
      properties: { title: { type: 'string' } },
    });
    expect(tools[0]!.annotations?.readOnlyHint).toBe(true);
    const r = await client.callTool({ name: 'queue_addBrief', arguments: { title: 'Fix login' } });
    expect(textOf(r)).toContain('Nothing ran yet');
    expect(cards).toEqual(['Fix login']);
    await client.close();
  });
});

describe('tier and requirement checks (D23.2)', () => {
  it('checks each call with the session’s requirement under Claude’s name for it', async () => {
    const seen: ToolCall[] = [];
    const asked: string[] = [];
    const requirement: ToolPermit = {
      check(call) {
        seen.push(call);
        if (call.tool === 'mcp__strukt__projects_list') return { decision: 'allow' };
        return { decision: 'ask', reason: 'It changes Queued.' };
      },
      async approve(call, reason) {
        asked.push(`${call.tool}: ${reason}`);
        return { allow: false, message: 'Not now.' };
      },
      ask: async () => null,
    };
    const cards: string[] = [];
    const e = await serve(homeLikeTools(cards), requirement);
    const client = await stdioClient(e);
    const read = await client.callTool({ name: 'projects_list', arguments: {} });
    expect(read.isError).toBeFalsy();
    expect(textOf(read)).toContain('harbor');
    const refused = await client.callTool({ name: 'queue_addBrief', arguments: { title: 'x' } });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toBe('Not now.');
    expect(cards).toEqual([]);
    expect(asked).toEqual(['mcp__strukt__queue_addBrief: It changes Queued.']);
    expect(seen.map((c) => c.tool)).toEqual(['mcp__strukt__projects_list', 'mcp__strukt__queue_addBrief']);
    const unknown = await client.callTool({ name: 'nope', arguments: {} });
    expect(unknown.isError).toBe(true);
    await client.close();
  });

  it('refuses what the requirement denies, and a requirement that throws refuses too', async () => {
    let throws = false;
    const requirement: ToolPermit = {
      check: () => {
        if (throws) throw new Error('boom');
        return { decision: 'deny', reason: 'Not in this chat.' };
      },
      approve: async () => ({ allow: true }),
      ask: async () => null,
    };
    const e = await serve(homeLikeTools([]), requirement);
    const client = await stdioClient(e);
    expect(textOf(await client.callTool({ name: 'projects_list', arguments: {} }))).toBe('Not in this chat.');
    throws = true;
    expect(textOf(await client.callTool({ name: 'projects_list', arguments: {} }))).toBe(
      'Strukt could not check this tool call.',
    );
    await client.close();
  });

  it('ends a call waiting on a card when the session closes', async () => {
    let aborted = false;
    const requirement: ToolPermit = {
      check: () => ({ decision: 'ask', reason: 'Asks.' }),
      approve: (_call, _reason, signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            resolve({ allow: false });
          });
        }),
      ask: async () => null,
    };
    const e = await serve(homeLikeTools([]), requirement);
    const client = await stdioClient(e);
    const call = client.callTool({ name: 'queue_addBrief', arguments: { title: 'x' } });
    await new Promise((r) => setTimeout(r, 200));
    await e.close();
    // The connection ends with the session: the call fails and its card wait is aborted.
    await expect(call).rejects.toThrow('the session has ended');
    expect(aborted).toBe(true);
    await client.close();
  });
});

describe('the stdio shim (D23.3)', () => {
  it('runs as its own process with Strukt’s Node and its token in the environment only', () => {
    const e = { socketPath: '/tmp/x.sock', token: 'secret-token', url: null } as unknown as HostEndpoint;
    const { stdio } = hostEndpointHandover(e);
    expect(stdio.command).toBe(process.execPath);
    expect(stdio.args).toHaveLength(1);
    expect(stdio.args.join(' ')).not.toContain('secret-token');
    expect(existsSync(stdio.args[0]!)).toBe(true);
    expect(stdio.env).toMatchObject({
      STRUKT_MCP_TOKEN: 'secret-token',
      STRUKT_MCP_SOCKET: '/tmp/x.sock',
      STRUKT_PROCESS: 'mcp',
    });
    expect(shimCommand({ STRUKT_MCP_SHIM_ENTRY: '/opt/shim.mjs' }).args).toEqual(['/opt/shim.mjs']);
  });

  it('exits with a note when started without an endpoint', async () => {
    const shim = shimCommand();
    const child = spawn(shim.command, shim.args, { env: { PATH: process.env.PATH ?? '' }, stdio: 'pipe' });
    let err = '';
    child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c));
    const code = await new Promise((r) => child.on('close', r));
    expect(code).toBe(2);
    expect(err).toContain('no endpoint');
  });

  it('answers a request with an error when the session is gone or the token is refused', async () => {
    const out = new PassThrough();
    const input = new PassThrough();
    let text = '';
    out.setEncoding('utf8').on('data', (c: string) => (text += c));
    const e = await serve(homeLikeTools([]));
    const logs: string[] = [];
    const done = runShim({
      socketPath: e.socketPath,
      token: 'wrong',
      input,
      output: out,
      log: (l) => logs.push(l),
    });
    input.write(`${JSON.stringify(initialize)}\n`);
    input.write('not json\n');
    // A notification gets no answer, even refused.
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    input.end();
    await done;
    const lines = text
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { id: unknown; error: { code: number } });
    expect(lines).toHaveLength(2);
    expect(lines.find((l) => l.id === 1)!.error.code).toBe(-32001);
    expect(lines.find((l) => l.id === null)!.error.code).toBe(-32700);
    expect(logs.join('\n')).not.toContain('wrong');

    const gone = new PassThrough();
    let goneText = '';
    const gin = new PassThrough();
    gone.setEncoding('utf8').on('data', (c: string) => (goneText += c));
    await e.close();
    const d2 = runShim({ socketPath: e.socketPath, token: e.token, input: gin, output: gone });
    gin.end(`${JSON.stringify(initialize)}\n`);
    await d2;
    expect(JSON.parse(goneText).error.message).toContain('session has ended');
  });

  it('reads plain JSON, batches and server-sent events', () => {
    expect(messagesIn('application/json', '{"id":1}')).toEqual([{ id: 1 }]);
    expect(messagesIn('application/json', '[{"id":1},{"id":2}]')).toHaveLength(2);
    expect(messagesIn('text/event-stream', 'event: message\ndata: {"id":3}\n\n: ping\n\n')).toEqual([
      { id: 3 },
    ]);
    expect(messagesIn('application/json', '')).toEqual([]);
  });
});

describe('serving a session’s host tools (D23)', () => {
  it('serves nothing for a session without host tools', async () => {
    expect(await serveSessionHostTools({})).toBeNull();
    expect(await serveSessionHostTools({ hostTools: { server: 'strukt', tools: [] } })).toBeNull();
  });

  it('a fake stdio agent, handed its config on stdin, calls the tools through the shim', async () => {
    const cards: string[] = [];
    const served = await serveSessionHostTools(
      { hostTools: homeLikeTools(cards), toolPermit: allowAll },
      { root },
    );
    open.push(served!.endpoint);
    const agent = path.join(import.meta.dirname, '../src/host-endpoint/fake-stdio-agent.ts');
    const child = spawn(process.execPath, [agent], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (c: string) => (out += c));
    child.stdin.end(
      JSON.stringify({
        mcpServers: { strukt: served!.handover.stdio },
        calls: [{ tool: 'projects_list' }, { tool: 'queue_addBrief', args: { title: 'Ship it' } }],
      }),
    );
    expect(await new Promise((r) => child.on('close', r))).toBe(0);
    const report = JSON.parse(out) as { tools: string[]; results: { text: string; isError: boolean }[] };
    expect(report.tools).toEqual(['projects_list', 'queue_addBrief']);
    expect(report.results[0]!.text).toContain('harbor');
    expect(report.results[1]!.isError).toBe(false);
    expect(cards).toEqual(['Ship it']);
  });
});
