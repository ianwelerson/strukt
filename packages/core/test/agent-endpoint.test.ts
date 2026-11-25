/**
 * D23: an agent that runs Strukt's tools over MCP. A fake stdio agent (its own process) gets its
 * MCP config on stdin, starts the shim, and calls the space tools through the session's endpoint.
 * Cards appear in the space and answers come back. No tokens are spent.
 */
import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry, type SessionOptions } from '@strukt/providers';
import type { SessionHostTools } from '@strukt/providers/host-endpoint';
import { overMcp, runFakeStdioAgent } from '@strukt/providers/host-endpoint/testing';
import { createFakeProvider, type FakeScript } from '@strukt/providers/testing';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, PUSH_TOOL_NAMES, SPACE_AGENT_TOOL_NAMES, spaceAgentTools, type Core } from '../src';

let tmp: string;
let database: Database;
let core: Core;
let spaceId: string;
let served: Map<SessionOptions, Promise<SessionHostTools | null>>;

async function waitFor<T>(fn: () => T | undefined | false, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Each turn's text is the calls to make, as JSON. The fake stdio agent makes them. */
const script: FakeScript = async function* ({ message, session }) {
  const s = await served.get(session.options);
  if (!s) {
    yield { type: 'text', text: 'no host tools' };
    return;
  }
  const calls = JSON.parse(message.text) as { tool: string }[];
  yield { type: 'text', text: JSON.stringify(await runFakeStdioAgent(s.handover.stdio, calls)) };
};

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-d23-'));
  database = openDatabase({ file: ':memory:' });
  const agent = overMcp(
    createFakeProvider({ id: 'mcp-agent', script, capabilities: { hostTools: true, spaceTools: true } }),
    { root: tmp },
  );
  served = agent.served;
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'mcp-agent', displayName: 'MCP agent', auth: 'none', tested: true },
    agent,
  );
  core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } }, commandDirs: [] });
  const projectId = core.projects.create({ repoPath: tmp, name: 'web' }).id;
  spaceId = core.spaces.create({
    projectId,
    title: 'Yearly price',
    branch: 'yearly',
    base: 'main',
    worktreePath: tmp,
  }).id;
});
afterEach(async () => {
  await core?.shutdown();
  database?.close();
  await rm(tmp, { recursive: true, force: true });
});

const lastText = () =>
  core.ai
    .timeline({ spaceId })
    .entries.filter((e) => e.kind === 'assistant')
    .at(-1)?.text;

describe('space tools over the session’s MCP endpoint (D23)', () => {
  it('a fake stdio agent asks you through the shim: a card appears and your answer comes back', async () => {
    await core.ai.send({
      spaceId,
      text: JSON.stringify([
        {
          tool: 'ask_user',
          args: { question: 'Monthly or yearly?', options: [{ label: 'Monthly' }, { label: 'Yearly' }] },
        },
        { tool: 'set_phase', args: { phase: 'build' } },
        { tool: 'add_todo', args: { title: 'Check the price page' } },
      ]),
    });
    const card = await waitFor(() => core.inbox.list({ spaceId }).find((c) => c.kind === 'question'));
    expect(card).toMatchObject({ title: 'Monthly or yearly?', blocking: true });
    core.inbox.answer({ cardId: card.id, choice: 1 });
    const text = await waitFor(() => lastText());
    const report = JSON.parse(text) as {
      tools: string[];
      results: { tool: string; text: string; isError: boolean }[];
    };
    // The space's own host tools and the space tools, all under one server.
    expect(report.tools).toEqual([
      'message_space',
      'set_status_line',
      ...PUSH_TOOL_NAMES,
      ...SPACE_AGENT_TOOL_NAMES,
    ]);
    expect(report.results[0]).toMatchObject({ tool: 'ask_user', text: 'Yearly', isError: false });
    expect(report.results[1]).toMatchObject({ text: 'Phase: build.' });
    expect(
      core.inbox.list({ spaceId }).some((c) => c.kind === 'todo' && c.title === 'Check the price page'),
    ).toBe(true);
    expect(core.ai.timeline({ spaceId }).entries.some((e) => e.text === 'Phase: build')).toBe(true);
  });

  it('asks before going on with request_approval, and a declined card says so', async () => {
    await core.ai.send({
      spaceId,
      text: JSON.stringify([
        {
          tool: 'request_approval',
          args: { action: 'Delete the old migrations', reason: 'They are unused.' },
        },
      ]),
    });
    const card = await waitFor(() => core.inbox.list({ spaceId }).find((c) => c.kind === 'approval'));
    expect(card).toMatchObject({ title: 'Delete the old migrations?', body: 'They are unused.' });
    core.inbox.answer({ cardId: card.id, allow: false, text: 'Keep them' });
    const report = JSON.parse(await waitFor(() => lastText())) as { results: { text: string }[] };
    expect(report.results[0]!.text).toBe('Not approved. The user said: Keep them Find another way or ask.');
  });

  it('records a wrong token as an event, and closing the session closes the socket', async () => {
    await core.ai.send({ spaceId, text: '[]' });
    await waitFor(() => lastText());
    const s = (await [...served.values()][0])!;
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          socketPath: s.endpoint.socketPath,
          path: '/mcp',
          method: 'POST',
          headers: { authorization: 'Bearer old' },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end('{}');
    });
    expect(status).toBe(401);
    expect(
      database.events.list({ types: ['ai.host_tools_rejected'] }).map((e) => [e.subjectId, e.data]),
    ).toEqual([[spaceId, { reason: 'wrong', provider: 'mcp-agent' }]]);
    await core.ai.runtime.closeProvider('mcp-agent');
    await waitFor(() => s.endpoint.closed);
    expect(existsSync(s.endpoint.socketPath)).toBe(false);
  });
});

describe('the space tools themselves', () => {
  const requirement = {
    check: () => ({ decision: 'allow' as const }),
    approve: async () => ({ allow: true }),
    ask: async () => null,
  };

  it('waits for memory, and stops waiting when the session ends', async () => {
    let level: string | null = 'critical';
    const ended = new AbortController();
    const tools = spaceAgentTools({
      spaceId,
      requirement,
      phase: () => undefined,
      memoryHold: () => level,
      signal: ended.signal,
      pollMs: 5,
    });
    const wait = tools.find((t) => t.name === 'wait_for_memory')!;
    const running = wait.run({});
    await new Promise((r) => setTimeout(r, 20));
    level = null;
    expect((await running).text).toBe('Memory is fine. Carry on.');
    level = 'emergency';
    const again = wait.run({});
    ended.abort();
    expect((await again).text).toMatch(/still short/);
  });

  it('reports a block as a card your reply answers, and a dismissed question says so', async () => {
    const tools = spaceAgentTools({
      spaceId,
      requirement,
      inbox: core.inbox,
      phase: () => undefined,
      memoryHold: () => null,
      signal: new AbortController().signal,
    });
    const blocked = tools.find((t) => t.name === 'report_blocked')!;
    expect((await blocked.run({ reason: 'The API key is missing.' })).isError).toBeFalsy();
    expect(core.inbox.list({ spaceId }).find((c) => c.kind === 'question')).toMatchObject({
      title: 'Blocked: The API key is missing.',
      blocking: false,
    });
    expect((await blocked.run({})).isError).toBe(true);
    const ask = tools.find((t) => t.name === 'ask_user')!;
    expect((await ask.run({ question: 'Which?' })).text).toMatch(/dismissed/);
    expect((await ask.run({ options: [] })).isError).toBe(true);
  });
});

describe('agent state for the sandbox (D23.4)', () => {
  it("hands sessionSetup the agent's state folder from its manifest", async () => {
    const seen: unknown[] = [];
    const db = openDatabase({ file: ':memory:' });
    const fake = createFakeProvider({ id: 'sample-agent' });
    const state = { dirs: ['~/.sample-agent'], protected: ['config.toml'] };
    const registry = new ProviderRegistry().register(
      {
        kind: 'agent',
        id: 'sample-agent',
        displayName: 'Sample',
        auth: 'none',
        tested: true,
        agentState: state,
      },
      fake,
    );
    const c = createCore(db, {
      ai: {
        registry,
        runtime: {
          idleCloseMs: 0,
          sessionSetup: (_space, purpose, agent) => {
            seen.push([purpose, agent]);
            return {};
          },
        },
      },
      commandDirs: [],
    });
    const p = c.projects.create({ repoPath: tmp, name: 'x' }).id;
    const s = c.spaces.create({ projectId: p, title: 'S', branch: 's', base: 'main', worktreePath: tmp }).id;
    await c.ai.send({ spaceId: s, text: 'hello' });
    await waitFor(() => c.ai.timeline({ spaceId: s }).live.status === 'idle');
    expect(seen).toEqual([['work', { id: 'sample-agent', agentState: state }]]);
    await c.shutdown();
    db.close();
  });
});
