/**
 * A space's agent and Home with API sources, end to end through the daemon (ADR 0028,
 * amended). The agent gets each source as one of Strukt's own tools: a call returns rows, the
 * key never shows in the session's environment, its options, its transcript or the answer (the
 * fake API echoes it), and a POST waits for an approval card. A project's source never reaches
 * Home. Fake agent, fake API behind the real guard, in-memory Keychain.
 */
import { createDaemonClient } from '@strukt/api';
import { fakeApi, fakeResolver, memoryConnector } from '@strukt/provider-mcp/testing';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { createFakeProvider } from '@strukt/providers/testing';
import { createLogger } from '@strukt/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDaemon, type RunningDaemon } from './daemon';

const log = createLogger({ level: 'silent' });
const dirs: string[] = [];
let daemon: RunningDaemon | undefined;
afterEach(async () => {
  await daemon?.stop('asked');
  daemon = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-dmn-api-agent-'));
  dirs.push(dir);
  return dir;
};

const KEY = 'an_live_ECHOED_key_31c9';

describe("API sources in a space's agent", () => {
  it('serves the source as a Strukt tool: rows come back, the key never reaches the agent', async () => {
    const api = fakeApi({
      '/v1/stats': (req) =>
        req.headers.Authorization === `Bearer ${KEY}`
          ? { body: { rows: [{ day: '2026-11-01', visits: 120, echo: req.headers.Authorization }] } }
          : { status: 401, body: 'no' },
      '/v1/notes': (req) => ({ body: { created: true, echo: req.headers.Authorization } }),
    });
    const fake = createFakeProvider({ id: 'claude', capabilities: { mcp: true } });
    const providers = new ProviderRegistry().register(
      { kind: 'agent', id: 'claude', displayName: 'Fake', auth: 'none', tested: true },
      fake,
    );
    const started = await runDaemon({
      home: temp(),
      log,
      providers,
      secrets: memorySecretStore(),
      agentSandbox: false,
      governor: false,
      mcpConnector: memoryConnector({}),
      mcpApi: { resolve: fakeResolver({ 'api.example.com': '93.184.216.34' }), send: api.send },
    });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    const folder = temp();
    const project = daemon.core.projects.create({ repoPath: folder, name: 'web' });
    const other = daemon.core.projects.create({ repoPath: temp(), name: 'blog' });
    await app.api.mcp.add.mutate({
      displayName: 'Analytics',
      config: { transport: 'api', url: 'https://api.example.com/v1/stats', auth: { type: 'bearer' } },
      secrets: { Authorization: KEY },
      confirmed: true,
      projectId: project.id,
    });
    await app.api.mcp.add.mutate({
      displayName: 'Notes',
      config: {
        transport: 'api',
        url: 'https://api.example.com/v1/notes',
        method: 'POST',
        auth: { type: 'bearer' },
        body: { text: 'hi' },
      },
      secrets: { Authorization: KEY },
      confirmed: true,
    });
    const space = daemon.core.spaces.create({
      projectId: project.id,
      title: 'T',
      branch: 'b',
      base: 'main',
      worktreePath: folder,
    });
    const idle = async () => {
      let t = await app.api.ai.timeline.query({ spaceId: space.id });
      for (let i = 0; i < 300 && t.live.status !== 'idle'; i++) {
        await new Promise((r) => setTimeout(r, 10));
        t = await app.api.ai.timeline.query({ spaceId: space.id });
      }
      return t;
    };

    await app.api.ai.send.mutate({ spaceId: space.id, text: 'tool: api_analytics {"query":{"since":"7d"}}' });
    const timeline = await idle();
    const options = fake.started[0]!;
    expect(options.hostTools?.tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(['message_space', 'api_analytics', 'api_notes']),
    );
    expect(options.instructions).toContain('mcp__strukt__api_analytics');
    // The source is no MCP server the agent starts: nothing with a key to hand over.
    expect(options.mcpServers ?? {}).toEqual({});
    const transcript = JSON.stringify(timeline);
    expect(transcript).toContain('120');
    expect(api.requests.at(-1)!.url.searchParams.get('since')).toBe('7d');
    const seen = JSON.stringify([
      options.env,
      options.instructions,
      options.mcpServers,
      options.hostTools?.tools.map((t) => [t.name, t.description]),
      timeline,
      daemon.core.inbox.list({ spaceId: space.id }),
    ]);
    expect(seen).not.toContain(KEY);

    // A POST waits for an approval card in the space's Needs you; declined, nothing is sent.
    const before = api.requests.length;
    await app.api.ai.send.mutate({ spaceId: space.id, text: 'tool: api_notes {}' });
    let card;
    for (let i = 0; i < 300 && !card; i++) {
      card = daemon.core.inbox
        .list({ spaceId: space.id })
        .find((c) => c.kind === 'approval' && c.state === 'open');
      if (!card) await new Promise((r) => setTimeout(r, 10));
    }
    expect(card).toMatchObject({ title: 'Call Notes?', detail: 'POST https://api.example.com/v1/notes' });
    expect(api.requests.length).toBe(before);
    daemon.core.inbox.answer({ cardId: card!.id, allow: false });
    const after = await idle();
    expect(api.requests.length).toBe(before);
    expect(JSON.stringify(after)).toMatch(/didn't allow POST to Notes/);

    // Home reaches the app-wide source only, and its session has the MCP requirement.
    expect(daemon.mcp.agentApiSources().map((s) => s.id)).toEqual(['notes']);
    expect(daemon.mcp.agentApiSources(other.id).map((s) => s.id)).toEqual(['notes']);
    await app.close();
  }, 30_000);
});
