/**
 * MCP calls end on time (F-006): each has a timeout, a sleep or a dropped connection stops it at
 * once and it tries once more when the Mac is back online, and Stop in a chat cuts it too. None
 * of these marks the server as failing: it was the call, not the server.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { openDatabase } from '@strukt/db';
import { memorySecretStore } from '@strukt/providers';
import {
  CallInterruptedError,
  CallStoppedError,
  CallTimeoutError,
  createInterrupts,
  withCallSignal,
} from '@strukt/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpHost, type AddServerInput } from '../src/index';
import { memoryConnector } from '../src/testing';

/** A server whose `slow` tool answers only when the test lets it; `ping` answers at once. */
function slowServer(state: { calls: number; release: (() => void)[] }) {
  return () => {
    const server = new Server({ name: 'slow', version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: [
        { name: 'slow', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
        { name: 'ping', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
      ],
    }));
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      state.calls++;
      if (req.params.name === 'slow') await new Promise<void>((resolve) => state.release.push(resolve));
      return { content: [{ type: 'text', text: 'done' }] };
    });
    return server;
  };
}

const SLOW: AddServerInput = {
  displayName: 'Slow',
  source: 'manual',
  config: { transport: 'stdio', command: 'slow-mcp', args: [] },
  confirmed: true,
};

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of open.splice(0)) await c();
});

async function setup(callTimeoutMs = 60_000) {
  const database = openDatabase({ file: ':memory:' });
  const state = { calls: 0, release: [] as (() => void)[] };
  const interrupts = createInterrupts();
  const host = createMcpHost(database, {
    secrets: memorySecretStore(),
    connector: memoryConnector({ 'slow-mcp': slowServer(state) }),
    interrupts,
    callTimeoutMs,
  });
  open.push(async () => {
    for (const r of state.release) r();
    await host.close();
    database.close();
  });
  const view = await host.add(SLOW);
  return { host, state, interrupts, id: view.id };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('MCP call limits', () => {
  it('stops waiting after the timeout, says so, and leaves the server connected', async () => {
    const { host, id } = await setup(50);
    const error = await host.call(id, 'slow', {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CallTimeoutError);
    expect(String((error as Error).message)).toBe("Slow didn't answer in 0 s.");
    expect(host.get(id).status).toBe('connected');
    // A caller can ask for its own timeout.
    await expect(host.call(id, 'slow', {}, { timeoutMs: 20 })).rejects.toBeInstanceOf(CallTimeoutError);
  });

  it('a sleep stops the call at once and it tries once more when back online', async () => {
    const { host, state, interrupts, id } = await setup();
    const pending = host.call(id, 'slow', {});
    await tick();
    expect(state.calls).toBe(1);
    interrupts.interrupt('sleep');
    await tick();
    // Waiting for the Mac to be back: no second call yet.
    expect(state.calls).toBe(1);
    interrupts.back();
    await tick();
    expect(state.calls).toBe(2);
    state.release.at(-1)!();
    await expect(pending).resolves.toMatchObject({ text: 'done' });
    expect(host.get(id).status).toBe('connected');
  });

  it('gives up when it is not back in time, and never marks the server', async () => {
    const { host, interrupts, id } = await setup();
    const pending = host.call(id, 'slow', {}, { retry: false });
    await tick();
    interrupts.interrupt('offline');
    await expect(pending).rejects.toBeInstanceOf(CallInterruptedError);
    expect(host.get(id).status).toBe('connected');
  });

  it('Stop in a chat cuts the call it is waiting on', async () => {
    const { host, id } = await setup();
    const stop = new AbortController();
    const pending = withCallSignal(stop.signal, () => host.call(id, 'slow', {}));
    await tick();
    stop.abort(new CallStoppedError('You stopped the chat.'));
    await expect(pending).rejects.toThrow('You stopped the chat.');
    expect(host.get(id).status).toBe('connected');
  });
});
