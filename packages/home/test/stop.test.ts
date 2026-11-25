/**
 * Stop and lost streams in a chat (F-002, UF-006): Stop cuts the calls a tool is making and
 * returns at once, it clears the turn even when the agent's stream is dead, and a turn whose
 * connection dropped and didn't pick up ends with an error you can retry from.
 */
import { createCore, type Core } from '@strukt/core';
import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry, type AgentEvent, type HostTool } from '@strukt/providers';
import { createFakeProvider, type FakeProvider, type FakeScript } from '@strukt/providers/testing';
import { callSignal, createInterrupts, type Interrupts } from '@strukt/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createHome, RECONNECT_GRACE_MS, STOP_GRACE_MS, type HomeService } from '../src/index';

const never = new Promise<never>(() => {});

/** `sample` runs the slow tool; `hang` streams a word and then nothing, ignoring Stop. */
const script: FakeScript = async function* ({ message, session }) {
  const tools = session.options.hostTools?.tools ?? [];
  if (message.text.includes('sample')) {
    yield { type: 'tool_use', id: 't1', name: 'mcp__strukt__slow_sample', input: {} } as AgentEvent;
    const out = await tools.find((t) => t.name === 'slow_sample')!.run({});
    yield { type: 'tool_result', toolUseId: 't1', ok: !out.isError, output: out.text } as AgentEvent;
    yield { type: 'text', text: 'Sampled.' } as AgentEvent;
    return;
  }
  if (message.text.includes('hang')) {
    yield { type: 'delta', text: 'Let me' } as AgentEvent;
    await never;
  }
  yield { type: 'text', text: 'Hello again.' } as AgentEvent;
};

interface Setup {
  database: Database;
  core: Core;
  home: HomeService;
  provider: FakeProvider;
  interrupts: Interrupts;
  folder: string;
  sampleCut: { at: number | null };
}
let s: Setup | undefined;
afterEach(async () => {
  vi.useRealTimers();
  if (!s) return;
  await s.home.shutdown();
  await s.core.shutdown();
  s.database.close();
  rmSync(s.folder, { recursive: true, force: true });
  s = undefined;
});

function setup(): Setup {
  const folder = mkdtempSync(join(tmpdir(), 'strukt-stop-'));
  const database = openDatabase({ file: ':memory:' });
  const provider = createFakeProvider({ script });
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    provider,
  );
  const interrupts = createInterrupts();
  const core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } }, interrupts });
  core.settings.set({ key: 'ai.provider', value: 'fake' });
  const sampleCut = { at: null as number | null };
  // A sample whose MCP call never answers on its own: only the turn's signal ends it.
  const slow: HostTool = {
    name: 'slow_sample',
    description: 'Samples a slow server.',
    input: z.object({}),
    readOnly: true,
    run: () =>
      new Promise((_, reject) => {
        const signal = callSignal();
        signal?.addEventListener('abort', () => {
          sampleCut.at = Date.now();
          reject(signal.reason as Error);
        });
      }),
  };
  const home = createHome({
    database,
    core,
    procedures: () => [],
    call: async () => undefined,
    cwd: folder,
    extraTools: () => [slow],
  });
  s = { database, core, home, provider, interrupts, folder, sampleCut };
  return s;
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
};

describe('Stop in a chat', () => {
  it('cuts the call a tool is waiting on and returns at once', async () => {
    const { home, sampleCut } = setup();
    await home.send({ text: 'sample the server' });
    await until(() => home.timeline().messages.some((m) => m.kind === 'tool'));
    const started = Date.now();
    await home.stop();
    expect(Date.now() - started).toBeLessThan(STOP_GRACE_MS);
    expect(sampleCut.at).not.toBeNull();
    expect(home.isRunning()).toBe(false);
    expect(home.timeline().running).toBe(false);
  });

  it('clears a turn whose stream is dead, and the next message runs', async () => {
    const { home, provider } = setup();
    await home.send({ text: 'hang please' });
    await until(() => provider.sessions.size > 0 && home.timeline().streaming.length > 0);
    const started = Date.now();
    await home.stop();
    expect(Date.now() - started).toBeLessThan(STOP_GRACE_MS + 500);
    expect(home.isRunning()).toBe(false);
    // The dead session is closed: the next message starts one that resumes it.
    const sessions = provider.started.length;
    await home.send({ text: 'are you there' });
    await until(() => !home.isRunning());
    expect(provider.started.length).toBe(sessions + 1);
    expect(home.timeline().messages.at(-1)).toMatchObject({ kind: 'assistant', text: 'Hello again.' });
  });

  it('a turn whose connection dropped and did not pick up ends with an error to retry from', async () => {
    const { home, interrupts, provider } = setup();
    await home.send({ text: 'hang please' });
    await until(() => provider.sessions.size > 0 && home.timeline().streaming.length > 0);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    interrupts.interrupt('offline');
    interrupts.back();
    await vi.advanceTimersByTimeAsync(RECONNECT_GRACE_MS + 1000);
    vi.useRealTimers();
    await until(() => !home.isRunning());
    expect(home.isRunning()).toBe(false);
    const last = home.timeline().messages.at(-1)!;
    expect(last).toMatchObject({ kind: 'error', data: { code: 'connection' } });
    expect(last.text).toMatch(/Send your message again to retry/);
  });
});
