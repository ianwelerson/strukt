// A Unix socket an agent's helpers reach a plugin worker through: the MCP servers (the Engine's
// space tools, the Dashboards builder) and Claude's hooks run as the agent's children, not inside
// Orca, so they can't call the plugin API. One JSON request per connection, one JSON answer back.
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { dirname } from 'node:path';

export type SocketHandler = (req: { op: string; spaceId?: string; [k: string]: unknown }) => Promise<unknown>;

export function serveSocket(path: string, handle: SocketHandler, log: (m: string) => void): Server {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) rmSync(path);
  const server = createServer((conn) => {
    let buf = '';
    conn.on('data', async (chunk) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      buf = '';
      try {
        const result = await handle(JSON.parse(line));
        conn.end(`${JSON.stringify({ ok: true, result })}\n`);
      } catch (e) {
        conn.end(`${JSON.stringify({ ok: false, error: (e as Error).message })}\n`);
      }
    });
    conn.on('error', () => undefined);
  });
  server.listen(path, () => log(`socket listening at ${path}`));
  server.on('error', (e) => log(`socket: ${e.message}`));
  return server;
}
