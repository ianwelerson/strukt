// Test helpers: the acme-shop mock project's dashboards and its acme-ops server, called over
// stdio as any MCP client would, and the page engine built for the browser as a page bundles it.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { WorkerHost } from '../src/pattern-worker';

const here = fileURLToPath(new URL('.', import.meta.url));
export const repo = resolve(here, '../../..');
export const acmeShop = join(repo, 'plugins/orca/testing/acme-shop');

export const acmeSpec = (id: 'ops' | 'sales') =>
  JSON.parse(readFileSync(join(acmeShop, '.strukt/dashboards', `${id}.json`), 'utf8')) as unknown;

export interface ToolResult {
  content: { type: string; text?: string }[];
  structuredContent?: unknown;
  isError?: boolean;
}

/** Calls tools of the acme-ops mock server; one process for the whole list. */
export async function callAcme(calls: { tool: string; args?: unknown }[]): Promise<ToolResult[]> {
  const child = spawn(process.execPath, [join(acmeShop, 'scripts/acme-ops-mcp.mjs')], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const out: ToolResult[] = [];
  let buf = '';
  const done = new Promise<void>((ok) => {
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, i)) as { id: number; result: ToolResult };
        buf = buf.slice(i + 1);
        out[msg.id] = msg.result;
        if (out.filter(Boolean).length === calls.length) ok();
      }
    });
  });
  calls.forEach((c, id) =>
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: c.tool, arguments: c.args ?? {} } })}\n`,
    ),
  );
  await done;
  child.kill();
  return out;
}

/** Builds a skills-shared file for the browser, as a page bundles it, and imports it. */
export async function browserBuild<T>(entry: string): Promise<{ module: T; code: string }> {
  const { esbuild, struktSources } = await import('../build.mjs');
  const dir = mkdtempSync(join(os.tmpdir(), 'skills-build-'));
  const outfile = join(dir, 'out.mjs');
  await esbuild.build({
    entryPoints: [join(repo, 'skills/shared/src', entry)],
    outfile,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    logLevel: 'error',
    plugins: [struktSources({ target: 'browser' })],
  });
  const code = readFileSync(outfile, 'utf8');
  writeFileSync(outfile, code);
  return { module: (await import(outfile)) as T, code };
}

/** Web Workers for Node tests: the page's worker script, run in a worker thread. */
export const threadWorkers: WorkerHost = {
  createWorker(source) {
    const prelude = `
      const { parentPort } = require('node:worker_threads');
      const self = { postMessage: (m) => parentPort.postMessage(m), onmessage: null };
      parentPort.on('message', (data) => self.onmessage && self.onmessage({ data }));
    `;
    const w = new Worker(prelude + source, { eval: true });
    const handle: ReturnType<WorkerHost['createWorker']> = {
      onmessage: null,
      onerror: null,
      postMessage: (m) => w.postMessage(m),
      terminate: () => void w.terminate(),
    };
    w.on('message', (data) => handle.onmessage?.({ data }));
    w.on('error', (e) => handle.onerror?.(e));
    return handle;
  },
};
