// strukt-home: Strukt's Home for an Orca bot. Add it to a bot with `orca bot tools add` (the Strukt
// panel shows the exact command), and the bot's chat can read Strukt and ask it to act. Reading
// tools answer at once. Acting tools never act on their own: each raises a card on the Strukt
// panel and waits for your yes there. Minimal MCP over stdio, no dependencies.
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';

const SOCKET = process.env.STRUKT_ENGINE_SOCKET;
const none = { type: 'object', properties: {}, additionalProperties: false };

const TOOLS = [
  {
    name: 'strukt_snapshot',
    description:
      'Strukt right now: memory and work slots, workspaces by state, what waits on the user, and the queue. Read this first.',
    inputSchema: none,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'queue_list',
    description: 'The queue in its order, with what each item waits for and its size.',
    inputSchema: none,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'needs_you',
    description: 'What waits on the user: plans to approve, questions, failed requirements.',
    inputSchema: none,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'memory_status',
    description: 'Free memory, the level, work slots and what the governor did lately.',
    inputSchema: none,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'queue_add',
    description:
      'Ask the user to add a brief to the queue. It is added only when they confirm it on the Strukt panel. Say what to build in their words.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        instructions: { type: 'string' },
        project: { type: 'string', description: 'The project name' },
      },
      required: ['title', 'project'],
      additionalProperties: false,
    },
  },
  {
    name: 'start_now',
    description:
      'Ask the user to start a queued item now, even if memory is tight. Starts only on their yes.',
    inputSchema: {
      type: 'object',
      properties: { item: { type: 'string', description: 'The queued item’s title or id' } },
      required: ['item'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_queue_paused',
    description: 'Ask the user to pause or run the queue. Changes only on their yes.',
    inputSchema: {
      type: 'object',
      properties: { paused: { type: 'boolean' } },
      required: ['paused'],
      additionalProperties: false,
    },
  },
];

function engine(req, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!SOCKET)
      return reject(
        new Error('STRUKT_ENGINE_SOCKET is not set. Add the tool with the command the Strukt panel shows.'),
      );
    const c = createConnection(SOCKET);
    let buf = '';
    const t = setTimeout(() => {
      c.destroy();
      reject(new Error('Strukt did not answer in time.'));
    }, timeoutMs);
    c.on('connect', () => c.write(`${JSON.stringify(req)}\n`));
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
      reject(new Error(`The Strukt plugin isn't running in Orca (${e.message}).`));
    });
  });
}

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
const ACTS = new Set(['queue_add', 'start_now', 'set_queue_paused']);

createInterface({ input: process.stdin }).on('line', async (line) => {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = req;
  if (method === 'initialize')
    send({
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'strukt-home', version: '0.1.0' },
      },
    });
  else if (method === 'tools/list') send({ id, result: { tools: TOOLS } });
  else if (method === 'tools/call') {
    try {
      const wait = ACTS.has(params.name) ? 15 * 60_000 : 15_000;
      const result = await engine({ op: `home.${params.name}`, args: params.arguments ?? {} }, wait);
      send({
        id,
        result: {
          content: [
            { type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result, null, 2) },
          ],
        },
      });
    } catch (e) {
      send({ id, result: { content: [{ type: 'text', text: e.message }], isError: true } });
    }
  } else if (id !== undefined) send({ id, error: { code: -32601, message: `No method ${method}` } });
});
