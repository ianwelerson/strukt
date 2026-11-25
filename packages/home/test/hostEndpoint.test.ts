/**
 * D23: Home's tools for an agent that runs them over MCP. A fake stdio agent calls a read tool
 * and a confirm tool through the shim: the read runs, the confirm only makes a card, exactly as
 * Claude's in-process tools do (ADR 0011).
 */
import { createCore, type Core } from '@strukt/core';
import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry, type SessionOptions } from '@strukt/providers';
import type { SessionHostTools } from '@strukt/providers/host-endpoint';
import { overMcp, runFakeStdioAgent } from '@strukt/providers/host-endpoint/testing';
import { createFakeProvider } from '@strukt/providers/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createHome, type HomeService } from '../src/index';
import type { RouterProcedure } from '../src/tools';

let database: Database;
let core: Core;
let home: HomeService;
let folder: string;
let served: Map<SessionOptions, Promise<SessionHostTools | null>>;
let called: string[];
let report: string;

const procedures: RouterProcedure[] = [
  { path: 'spaces.list', kind: 'query', meta: { tier: 'read', title: 'List spaces' }, input: undefined },
  {
    path: 'queue.addBrief',
    kind: 'mutation',
    meta: { tier: 'confirm', title: 'Add a brief' },
    input: z.object({ title: z.string().min(1) }).strict(),
  },
  { path: 'spaces.delete', kind: 'mutation', meta: { tier: 'never' }, input: undefined },
];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'strukt-home-mcp-'));
  database = openDatabase({ file: ':memory:' });
  called = [];
  report = '';
  const agent = overMcp(
    createFakeProvider({
      script: async function* ({ message, session }) {
        const s = await served.get(session.options);
        const calls = JSON.parse(message.text.slice(message.text.indexOf('['))) as { tool: string }[];
        report = JSON.stringify(await runFakeStdioAgent(s!.handover.stdio, calls));
        yield { type: 'text', text: 'Done.' };
      },
    }),
    { root: folder },
  );
  served = agent.served;
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    agent,
  );
  core = createCore(database, { ai: { registry, runtime: { idleCloseMs: 0 } } });
  core.settings.set({ key: 'ai.provider', value: 'fake' });
  home = createHome({
    database,
    core,
    procedures: () => procedures,
    call: async (path) => {
      called.push(path);
      return [{ id: 'sp1', title: 'Yearly price' }];
    },
    cwd: folder,
  });
});
afterEach(async () => {
  await home.shutdown();
  database.close();
  rmSync(folder, { recursive: true, force: true });
});

describe("Home's tools over the session's MCP endpoint", () => {
  it('a read runs and a confirm only makes a card, through the shim', async () => {
    await home.send({
      text: JSON.stringify([
        { tool: 'spaces_list', args: {} },
        { tool: 'queue_addBrief', args: { title: 'Fix login' } },
        { tool: 'spaces_delete', args: {} },
      ]),
    });
    for (let i = 0; i < 600 && !report; i++) await new Promise((r) => setTimeout(r, 10));
    const r = JSON.parse(report) as { tools: string[]; results: { text: string; isError: boolean }[] };
    expect(r.tools).toContain('spaces_list');
    expect(r.tools).toContain('queue_addBrief');
    expect(r.tools).not.toContain('spaces_delete');
    expect(r.results[0]!.text).toContain('Yearly price');
    expect(r.results[1]!.text).toMatch(/Nothing has run yet/);
    expect(r.results[2]!.isError).toBe(true);
    expect(called).toEqual(['spaces.list']);
    expect(home.store.actions('pending').some((a) => a.kind === 'call' && a.path === 'queue.addBrief')).toBe(
      true,
    );
  });
});
