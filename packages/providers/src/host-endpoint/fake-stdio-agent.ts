/**
 * A fake stdio agent for tests (D23): a separate process that reads its MCP config on stdin, the
 * way Strukt hands configs over, starts the `strukt` server it names (the shim) as a stdio MCP
 * server, lists its tools, makes the calls it was given and prints what came back as one JSON
 * line. It speaks plain JSON-RPC lines and spends no tokens.
 *
 * Stdin: `{ "mcpServers": { "strukt": { command, args, env } }, "calls": [{ "tool", "args" }] }`.
 * Stdout: `{ "tools": [names], "results": [{ "tool", "text", "isError" }] }`.
 *
 * Node builtins and erasable TypeScript only, so Node runs it as is.
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

interface Config {
  mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
  calls: { tool: string; args?: Record<string, unknown> }[];
}

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  let text = '';
  for await (const chunk of stream) text += String(chunk);
  return text;
}

async function main(): Promise<number> {
  const config = JSON.parse(await readAll(process.stdin)) as Config;
  const server = config.mcpServers.strukt;
  if (!server) return 2;
  const child = spawn(server.command, server.args, {
    env: { PATH: process.env.PATH ?? '', ...server.env },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const waiting = new Map<number, (message: Record<string, unknown>) => void>();
  createInterface({ input: child.stdout! }).on('line', (line) => {
    const m = JSON.parse(line) as Record<string, unknown>;
    if (typeof m.id === 'number') waiting.get(m.id)?.(m);
  });
  let next = 0;
  const call = (method: string, params: unknown) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = ++next;
      waiting.set(id, resolve);
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const init = await call('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'fake-stdio-agent', version: '1.0.0' },
  });
  if (init.error) {
    process.stdout.write(`${JSON.stringify({ error: init.error })}\n`);
    child.stdin!.end();
    return 1;
  }
  child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const listed = await call('tools/list', {});
  const tools = ((listed.result as { tools?: { name: string }[] } | undefined)?.tools ?? []).map(
    (t) => t.name,
  );
  const results: { tool: string; text: string; isError: boolean }[] = [];
  for (const c of config.calls) {
    const r = await call('tools/call', { name: c.tool, arguments: c.args ?? {} });
    const result = r.result as { content?: { text?: string }[]; isError?: boolean } | undefined;
    const error = r.error as { message?: string } | undefined;
    results.push({
      tool: c.tool,
      text: result?.content?.map((x) => x.text ?? '').join('\n') ?? error?.message ?? '',
      isError: Boolean(result?.isError || error),
    });
  }
  child.stdin!.end();
  process.stdout.write(`${JSON.stringify({ tools, results })}\n`);
  return 0;
}

if (import.meta.main) process.exitCode = await main();
