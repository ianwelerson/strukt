// strukt-dashboards: the MCP server an agent gets when you start Build with AI (added to its
// launch by the plugin's agent.launch.before hook). It lists Strukt's dashboard builder tools and
// forwards each call to the Dashboards worker over its Unix socket. Minimal MCP over stdio:
// initialize, tools/list, tools/call. No dependencies.
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';

const SOCKET = process.env.STRUKT_DASH_SOCKET;
const SESSION = process.env.STRUKT_DASH_SESSION;

function worker(req, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!SOCKET) return reject(new Error('STRUKT_DASH_SOCKET is not set'));
    const c = createConnection(SOCKET);
    let buf = '';
    const t = setTimeout(() => {
      c.destroy();
      reject(new Error('Strukt Dashboards did not answer in time'));
    }, timeoutMs);
    c.on('connect', () => c.write(`${JSON.stringify({ ...req, sessionId: SESSION })}\n`));
    c.on('data', (d) => (buf += d));
    c.on('end', () => {
      clearTimeout(t);
      try {
        const msg = JSON.parse(buf);
        if (msg.ok) resolve(msg.result);
        else reject(new Error(msg.error));
      } catch (e) {
        reject(e);
      }
    });
    c.on('error', (e) => {
      clearTimeout(t);
      reject(new Error(`Strukt Dashboards isn't reachable: ${e.message}`));
    });
  });
}

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
// Building and changing wait for the user on the plan card; sampling waits for the servers.
const WAIT = { dashboardBuilder_build: 31 * 60_000, dashboardBuilder_change: 31 * 60_000 };

createInterface({ input: process.stdin }).on('line', async (line) => {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = req;
  if (method === 'initialize') {
    send({
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'strukt-dashboards', version: '0.1.0' },
      },
    });
  } else if (method === 'tools/list') {
    try {
      const { tools } = await worker({ op: 'tools' }, 15_000);
      send({ id, result: { tools } });
    } catch (e) {
      send({ id, error: { code: -32603, message: String(e.message ?? e) } });
    }
  } else if (method === 'tools/call') {
    try {
      const result = await worker(
        { op: 'call', name: params.name, args: params.arguments ?? {} },
        WAIT[params.name] ?? 120_000,
      );
      send({
        id,
        result: {
          content: [
            { type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result, null, 2) },
          ],
        },
      });
    } catch (e) {
      send({ id, result: { isError: true, content: [{ type: 'text', text: String(e.message ?? e) }] } });
    }
  } else if (id !== undefined) send({ id, error: { code: -32601, message: `Unknown method ${method}` } });
});
