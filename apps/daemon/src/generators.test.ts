/**
 * D24's acceptance, with the daemon's own wiring: with a text generator's switch on, a handover
 * runs against a fake chat completions server and a fake Ollama. With it off, nothing calls them.
 * When a generator fails, the handover goes to Claude's small model and Activity says so.
 */
import { createCore, type Core } from '@strukt/core';
import { openDatabase, type Database } from '@strukt/db';
import { startFakeChat, type FakeChat } from '@strukt/provider-openai-compatible/testing';
import { memorySecretStore, type ProviderRegistry } from '@strukt/providers';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createProviders, experimentalProviders } from './providers';

let tmp: string;
let database: Database;
let core: Core;
const servers: FakeChat[] = [];
afterEach(async () => {
  await core?.shutdown();
  database?.close();
  await Promise.all(servers.splice(0).map((s) => s.close()));
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

async function waitFor<T>(fn: () => T | undefined | false, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

const HANDOVER = '## Decisions\n- Keep the yearly toggle\n## Still to do\n- Rounding';

async function setup() {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-generators-'));
  const endpoint = await startFakeChat({ models: ['qwen3-4b'], answer: () => `${HANDOVER} (endpoint)` });
  const ollama = await startFakeChat({
    models: ['llama3.2:3b'],
    errorShape: 'string',
    answer: () => `${HANDOVER} (ollama)`,
  });
  servers.push(endpoint, ollama);
  database = openDatabase({ file: ':memory:' });
  // The scripted Claude and its small model: no tokens, nothing leaves the Mac.
  const registry: ProviderRegistry = createProviders({ env: { STRUKT_FAKE_AGENT: '1' } });
  core = createCore(database, {
    providers: registry,
    ai: { registry, runtime: { idleCloseMs: 0 } },
    secrets: memorySecretStore(),
    experimental: experimentalProviders({
      secrets: memorySecretStore(),
      registry,
      generatorConfig: (id) => core.settings.get()['ai.generators'][id] ?? {},
    }),
  });
  const project = core.projects.create({ repoPath: tmp, name: 'web' });
  const spaceId = core.spaces.create({
    projectId: project.id,
    title: 'Yearly price',
    branch: 'b',
    base: 'main',
    worktreePath: tmp,
  }).id;
  await core.ai.runtime.send(spaceId, { text: 'Show the per-month price' });
  await waitFor(() => core.ai.timeline({ spaceId }).live.status === 'idle');
  const on = async (id: string, baseUrl: string, model: string) => {
    core.experimental.set({ providerId: id, on: true, confirmed: true });
    await core.generators.configure({ id, baseUrl, model, use: true });
  };
  return { endpoint, ollama, spaceId, registry, on };
}

describe('text generators in the daemon (D24)', () => {
  it('runs a handover against a fake endpoint and a fake Ollama only with their switch on', async () => {
    const { endpoint, ollama, spaceId, on } = await setup();

    // Off: Claude's small model writes it, and nothing reaches either server.
    const off = await core.ai.chapters.draftHandover({ spaceId });
    expect(off.source).toBe('ai');
    expect(endpoint.requests).toHaveLength(0);
    expect(ollama.requests).toHaveLength(0);

    await on('openai-compatible', endpoint.base, 'qwen3-4b');
    const viaEndpoint = await core.ai.chapters.draftHandover({ spaceId });
    expect(viaEndpoint).toMatchObject({ source: 'ai', handover: `${HANDOVER} (endpoint)` });
    const sent = endpoint.chats()[0]!.body as {
      model: string;
      messages: { role: string; content: string }[];
    };
    expect(sent.model).toBe('qwen3-4b');
    expect(sent.messages[1]!.content).toContain('Show the per-month price');

    await on('ollama', ollama.base, 'llama3.2:3b');
    const viaOllama = await core.ai.chapters.draftHandover({ spaceId });
    expect(viaOllama.handover).toBe(`${HANDOVER} (ollama)`);
    expect(ollama.chats()).toHaveLength(1);

    // Activity counts their tokens, and a model on this Mac costs nothing.
    const rows = core.calls.list({ kinds: ['model'] }).filter((r) => r.service === 'ollama');
    expect(rows[0]).toMatchObject({ outcome: 'ok', costUsd: 0 });

    // Off again: back to Claude, and the servers hear nothing more.
    core.experimental.set({ on: false });
    const back = await core.ai.chapters.draftHandover({ spaceId });
    expect(back.handover).not.toMatch(/endpoint|ollama/);
    expect(endpoint.chats()).toHaveLength(1);
    expect(ollama.chats()).toHaveLength(1);
  });

  it('hands a failed handover to Claude, and Activity says so', async () => {
    const { ollama, spaceId, on } = await setup();
    await on('ollama', ollama.base, 'llama3.2:3b');
    await ollama.close();
    const draft = await core.ai.chapters.draftHandover({ spaceId });
    expect(draft.source).toBe('ai');
    expect(draft.handover).not.toContain('(ollama)');
    const rows = core.calls.list({ kinds: ['model'] });
    expect(rows.find((r) => r.service === 'ollama')).toMatchObject({
      outcome: 'error',
      error: expect.stringMatching(/Ollama isn't answering/),
    });
    expect(rows.find((r) => /after Ollama failed/.test(r.name))).toMatchObject({ outcome: 'ok' });
  });
});
