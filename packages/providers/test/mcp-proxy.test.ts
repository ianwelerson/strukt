import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { McpServerSpec, ToolCall, ToolPermit } from '../src/agent';
import { memorySecretStore } from '../src/secrets';
import {
  hostEndpointHandover,
  launchOf,
  proxyMcpServer,
  serveHostTools,
  type HostEndpoint,
  type ProxiedServer,
} from '../src/host-endpoint';

const root = mkdtempSync(path.join(tmpdir(), 'px-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const closing: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  for (const c of closing.splice(0).reverse()) await c.close();
});

const secrets = memorySecretStore();
void secrets.set('mcp.docs.token', 'tok-1');
const stdioSpec: McpServerSpec = {
  transport: 'stdio',
  command: 'docs-mcp',
  args: ['--stdio'],
  env: { MODE: 'fast' },
  secretEnv: { DOCS_TOKEN: 'mcp.docs.token' },
};

/** A server like one you added: a read tool, a write tool, and a name no endpoint accepts. */
function fakeServer(calls: string[]) {
  const server = new Server({ name: 'docs', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      {
        name: 'search',
        description: 'Searches the docs.',
        inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
        annotations: { readOnlyHint: true },
      },
      { name: 'publish', description: 'Publishes a page.', inputSchema: { type: 'object' } },
      { name: 'bad name!', description: 'Skipped.', inputSchema: { type: 'object' } },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, (req) => {
    calls.push(`${req.params.name} ${JSON.stringify(req.params.arguments ?? {})}`);
    if (req.params.name === 'publish')
      return { content: [{ type: 'text', text: 'Not allowed here.' }], isError: true };
    return { content: [{ type: 'text', text: `found ${String(req.params.arguments?.q)}` }] };
  });
  return server;
}

async function proxied(calls: string[]): Promise<ProxiedServer> {
  const [client, side] = InMemoryTransport.createLinkedPair();
  const server = fakeServer(calls);
  await server.connect(side);
  closing.push(server);
  const p = await proxyMcpServer('docs', stdioSpec, { secrets, transport: () => client });
  closing.push(p);
  return p;
}

describe('your MCP servers through Strukt (D25.5)', () => {
  it('starts a server’s program under the session’s profile, with its secrets in its environment only', async () => {
    const launch = await launchOf(stdioSpec, {
      secrets,
      profile: '(version 1)',
      env: { PATH: '/usr/bin', HOME: '/Users/me', DROPPED: undefined },
    });
    expect(launch).toEqual({
      stdio: {
        command: '/usr/bin/sandbox-exec',
        args: ['-p', '(version 1)', 'docs-mcp', '--stdio'],
        env: {
          PATH: '/usr/bin',
          HOME: '/Users/me',
          MODE: 'fast',
          DOCS_TOKEN: 'tok-1',
          STRUKT_PROCESS: 'mcp',
        },
      },
    });
    const bare = await launchOf(stdioSpec, { secrets });
    expect(bare).toMatchObject({ stdio: { command: 'docs-mcp', args: ['--stdio'] } });
  });

  it('lists the server’s tools with their own schemas and read-only hints, and forwards calls', async () => {
    const calls: string[] = [];
    const p = await proxied(calls);
    expect(p.set.server).toBe('docs');
    expect(p.set.tools.map((t) => [t.name, t.readOnly])).toEqual([
      ['search', true],
      ['publish', false],
    ]);
    expect(p.set.tools[0]!.input).toMatchObject({ type: 'object', required: ['q'] });
    expect(await p.set.tools[0]!.run({ q: 'tokens' })).toEqual({ text: 'found tokens' });
    expect(await p.set.tools[1]!.run({})).toEqual({ text: 'Not allowed here.', isError: true });
    expect(calls).toEqual(['search {"q":"tokens"}', 'publish {}']);
  });

  it('says which server didn’t start', async () => {
    await expect(
      proxyMcpServer('docs', stdioSpec, {
        secrets,
        transport: () => new StdioClientTransport({ command: '/nonexistent/docs-mcp', args: [] }),
      }),
    ).rejects.toThrow(/^docs didn’t start: /);
  });

  it('serves them under the server’s name, so the guard decides and asks before a call reaches it', async () => {
    const calls: string[] = [];
    const p = await proxied(calls);
    const checked: ToolCall[] = [];
    const asked: string[] = [];
    const permit: ToolPermit = {
      check: (c) => {
        checked.push(c);
        return c.tool === 'mcp__docs__publish'
          ? { decision: 'ask', reason: 'Publishes a page' }
          : { decision: 'allow' };
      },
      approve: async (c) => {
        asked.push(c.tool);
        return { allow: false, message: 'Not now.' };
      },
      ask: async () => null,
    };
    const e: HostEndpoint = await serveHostTools({ tools: p.set, requirement: permit, root });
    closing.push(e);
    const { stdio } = hostEndpointHandover(e);
    const client = new Client({ name: 'agent', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({ command: stdio.command, args: stdio.args, env: stdio.env, stderr: 'pipe' }),
    );
    closing.push(client);
    const listed = await client.listTools();
    // The server's own schema, not a loose object.
    expect(listed.tools.find((t) => t.name === 'search')?.inputSchema).toMatchObject({ required: ['q'] });
    const found = await client.callTool({ name: 'search', arguments: { q: 'mcp' } });
    expect(found.content).toEqual([{ type: 'text', text: 'found mcp' }]);
    const refused = await client.callTool({ name: 'publish', arguments: {} });
    expect(refused).toMatchObject({ isError: true, content: [{ type: 'text', text: 'Not now.' }] });
    expect(checked.map((c) => c.tool)).toEqual(['mcp__docs__search', 'mcp__docs__publish']);
    expect(asked).toEqual(['mcp__docs__publish']);
    // A call you refused never reached the server.
    expect(calls).toEqual(['search {"q":"mcp"}']);
  });
});
