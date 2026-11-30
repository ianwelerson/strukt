import { calendarHostOf, calendarProviderFor } from './today';
import { createCore, type Core, type CoreOptions } from '@strukt/core';
import { openDatabase, type Database } from '@strukt/db';
import { createLogger, newToken } from '@strukt/shared';
import type { ThemeSource, ThemeState } from '@strukt/editor';
import { createLocalCi } from '@strukt/verify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDaemonClient, type DaemonClient } from './client';
import { startApiServer, type ApiServer } from './server';
import type { ApiContext, TerminalChunk, TerminalControl, TerminalInfo } from './trpc';
import { routerCall } from './procedures';

export interface TestDaemon {
  core: Core;
  database: Database;
  /** Calls the fake editor server received. */
  editorCalls: string[];
  server: ApiServer;
  socketPath: string;
  token: string;
  stops: string[];
  /** Spaces whose terminals were stopped, with their folders. */
  terminalStops: { spaceId: string; folder: string | null }[];
  client(token?: string): DaemonClient;
  close(): Promise<void>;
}

/** An API server on a temporary socket over an in-memory database (tests only). */
export async function startTestDaemon(
  options: CoreOptions = {},
  /** More services for the context (the MCP host, skills), built over the same database. */
  extras: (
    core: Core,
    call: (path: string, input: unknown) => Promise<unknown>,
  ) => Partial<Pick<ApiContext, 'mcp' | 'skills' | 'home' | 'dashboards'>> = () => ({}),
): Promise<TestDaemon> {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-api-'));
  const socketPath = join(dir, 'daemon.sock');
  const token = newToken();
  const database = openDatabase({ file: ':memory:' });
  const core = createCore(database, {
    checksRunner: createLocalCi(),
    today: { calendarProvider: calendarProviderFor, hostOf: calendarHostOf },
    ...options,
  });
  const stops: string[] = [];
  const terminalStops: { spaceId: string; folder: string | null }[] = [];
  const clients: DaemonClient[] = [];
  const editorCalls: string[] = [];
  let editorRunning = false;
  const userData = { settings: '{}', keybindings: '[]' };
  const snippets: Record<string, string> = {};
  // Home's tools call the router with this same context.
  let context: ApiContext | null = null;
  const call = (path: string, input: unknown) => routerCall(context!)(path, input);
  context = {
    core,
    ...extras(core, call),
    log: createLogger({ level: 'silent' }),
    daemon: {
      pid: process.pid,
      version: '0.0.0-test',
      startedAt: Date.now(),
      dataDir: '/tmp/strukt-test-home',
      secretStore: { kind: 'keychain', service: 'Strukt (0123456789ab)' },
      lastTickAgeMs: () => null,
      requestStop: (reason) => stops.push(reason),
      markUserActive: () => {},
      noteCall: () => {},
      connections: () => 0,
    },
    // Terminals that stop without processes: each stop is recorded.
    terminals: fakeTerminals((spaceId, folder) => terminalStops.push({ spaceId, folder })),
    // A run command that "runs" without a process: start records it, stop ends it.
    run: (() => {
      const runs = new Map<string, { command: string; port: number | null; state: 'running' | 'stopped' }>();
      const status = (spaceId: string) => {
        const r = runs.get(spaceId);
        return {
          state: r?.state ?? ('idle' as const),
          command: r?.command ?? null,
          port: r?.port ?? null,
          pid: null,
          exitCode: null,
          startedAt: r ? 1 : null,
          lines: r ? [{ seq: 1, text: `$ ${r.command}` }] : [],
          lastSeq: r ? 1 : 0,
        };
      };
      const start = (spaceId: string, input: { command: string; port: number | null }) => {
        runs.set(spaceId, { command: input.command, port: input.port, state: 'running' });
        return status(spaceId);
      };
      return {
        start,
        status,
        stop: async (spaceId: string) => {
          const r = runs.get(spaceId);
          if (r) r.state = 'stopped';
          return status(spaceId);
        },
        restart: async (spaceId: string, input: { command: string; port: number | null }) =>
          start(spaceId, input),
        stopAll: async () => {},
      };
    })(),
    editor: {
      start: async () => {
        editorCalls.push('start');
        editorRunning = true;
        return { remoteAuthority: '127.0.0.1:50000', commit: 'f'.repeat(40), generation: 1 };
      },
      stop: async () => {
        editorCalls.push('stop');
        editorRunning = false;
      },
      touch: () => {
        editorCalls.push('touch');
      },
      status: () => ({
        state: editorRunning ? 'running' : 'stopped',
        pid: editorRunning ? 1234 : null,
        port: editorRunning ? 50000 : null,
        restarts: 0,
        lastError: null,
        generation: editorRunning ? 1 : 0,
        stoppedBecause: null,
        install: null,
      }),
      versions: { workbench: '0.0.0', vscode: '0.0.0', server: '0.0.0', commit: 'f'.repeat(40) },
      userData: () => ({ ...userData, snippets: { ...snippets } }),
      saveUserData: (file, content) => {
        if (content.trim().startsWith('!')) throw new Error(`${file} is not valid JSON.`);
        userData[file] = content;
      },
      saveSnippet: (name, content) => {
        if (content === null) delete snippets[name];
        else snippets[name] = content;
      },
      importPreview: async () => ({
        source: { userDir: '/vscode/User', extensionsDir: '/vscode/extensions' },
        found: true,
        settings: { count: 1, skipped: [] },
        keybindings: { count: 0 },
        snippets: { files: [] },
        extensions: [],
        theme: null,
        unreadable: [],
        last: null,
      }),
      importFromVsCode: async (choice) => {
        editorCalls.push(`import ${JSON.stringify(choice)}`);
        return { settings: 1, keybindings: 0, snippets: 0, installed: [], failed: [] };
      },
      // One theme for the app and every editor: recorded, nothing installs.
      themes: (() => {
        let theme = { name: 'One Dark Pro Night Flat', source: 'default' as ThemeSource };
        const state = (): ThemeState => ({
          ...theme,
          label: theme.name,
          kind: 'dark',
          installed: true,
          colors: { 'editor.background': '#16191d' },
          themes: [],
          offer: null,
        });
        return {
          state,
          search: async () => ({ results: [], error: null }),
          set: (name: string) => {
            editorCalls.push(`theme ${name}`);
            theme = { name, source: 'chosen' };
            return state();
          },
          install: async (id: string) => {
            editorCalls.push(`install-theme ${id}`);
            return { themes: [], applied: null, state: state() };
          },
          dismissOffer: state,
        };
      })(),
    },
  };
  const server = await startApiServer({ socketPath, token, context });
  return {
    core,
    database,
    editorCalls,
    server,
    socketPath,
    token,
    stops,
    terminalStops,
    client(t = token) {
      const c = createDaemonClient({ socketPath, token: t });
      clients.push(c);
      return c;
    },
    async close() {
      await Promise.all(clients.map((c) => c.close()));
      await context?.home?.shutdown();
      await server.close();
      await core.shutdown();
      database.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Terminals without processes: each one echoes what you type, `run <name>` makes `<name>` its
 * running program until a Ctrl-C, and `exit` ends it. Stops are recorded through `onStop`.
 */
export function fakeTerminals(onStop?: (spaceId: string, folder: string | null) => void): TerminalControl & {
  opened: { spaceId: string; cwd: string; env: Record<string, string>; command?: string[] }[];
} {
  interface Fake {
    info: TerminalInfo;
    out: string;
    line: string;
    listeners: Set<(chunk: TerminalChunk) => void>;
  }
  const terms = new Map<string, Fake>();
  const opened: { spaceId: string; cwd: string; env: Record<string, string>; command?: string[] }[] = [];
  let n = 0;
  const print = (t: Fake, data: string) => {
    const offset = t.out.length;
    t.out += data;
    for (const l of t.listeners) l({ offset, data });
  };
  const end = (t: Fake) => {
    terms.delete(t.info.id);
    for (const l of t.listeners) l({ exit: 0 });
    t.listeners.clear();
  };
  return {
    opened,
    stop: async (spaceId, folder) => {
      onStop?.(spaceId, folder);
      const mine = [...terms.values()].filter((t) => t.info.spaceId === spaceId);
      for (const t of mine) end(t);
      return Math.max(1, mine.length);
    },
    list: (spaceId) =>
      [...terms.values()].filter((t) => t.info.spaceId === spaceId).map((t) => ({ ...t.info })),
    get: (id) => {
      const t = terms.get(id);
      return t ? { ...t.info } : null;
    },
    open(spaceId, input) {
      n++;
      opened.push({
        spaceId,
        cwd: input.cwd,
        env: input.env,
        ...(input.command ? { command: input.command } : {}),
      });
      const info: TerminalInfo = {
        id: `term_${n}`,
        spaceId,
        title: input.title ?? input.command?.[0] ?? 'zsh',
        pid: 90_000 + n,
        running: null,
        startedAt: Date.now(),
      };
      const t: Fake = { info, out: '', line: '', listeners: new Set() };
      terms.set(info.id, t);
      print(t, '$ ');
      return { ...info };
    },
    write(id, data) {
      const t = terms.get(id);
      if (!t) return;
      for (const ch of data) {
        if (ch === '\x03') {
          t.info.running = null;
          print(t, '^C\r\n$ ');
        } else if (ch === '\r') {
          const cmd = t.line.trim();
          t.line = '';
          print(t, '\r\n');
          if (cmd === 'exit') return end(t);
          const run = /^run (\S+)/.exec(cmd);
          if (run) t.info.running = run[1]!;
          else print(t, `${cmd ? `ran ${cmd}\r\n` : ''}$ `);
        } else {
          t.line += ch;
          print(t, ch);
        }
      }
    },
    resize() {},
    async close(id) {
      const t = terms.get(id);
      if (t) end(t);
    },
    attach(id, from, listener) {
      const t = terms.get(id);
      if (!t) {
        listener({ exit: null });
        return () => {};
      }
      if (from < t.out.length) listener({ offset: from, data: t.out.slice(from) });
      t.listeners.add(listener);
      return () => t.listeners.delete(listener);
    },
  };
}
