// strukt-space: the MCP server a space's agent gets (added to Claude with --mcp-config by the
// agent.launch.before hook). It forwards each tool to the engine over its Unix socket.
// Minimal MCP over stdio: initialize, tools/list, tools/call. No dependencies.
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';

const SOCKET = process.env.STRUKT_ENGINE_SOCKET;
const SPACE = process.env.STRUKT_SPACE_ID;
/** Set for a check agent (the code review, the preview check): its only tool is the report. */
const CHECK = process.env.STRUKT_CHECK_ID;

const TOOLS = [
  {
    name: 'strukt_phase',
    description:
      "The space's workflow phase, what it asks of you, and the gates that must pass before it moves on.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'ask_user',
    description:
      'Ask the user a question in Strukt (a card in its Needs you list) and wait for the answer. Offer options and say which you recommend.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        options: { type: 'array', items: { type: 'string' } },
        recommended: { type: 'string' },
      },
      required: ['question'],
      additionalProperties: false,
    },
  },
  {
    name: 'wait_for_memory',
    description: 'Before a heavy command (a full test run, a build), wait until the Mac has memory for it.',
    inputSchema: { type: 'object', properties: { reason: { type: 'string' } }, additionalProperties: false },
  },
];

const REPORT = {
  name: 'strukt_report_check',
  description:
    "Report this check's result to Strukt, once, when you are done. The review: summary and findings. The preview check: preview (and visual when you were given a design reference).",
  inputSchema: {
    type: 'object',
    properties: {
      summary: { type: 'string' },
      findings: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            file: { type: 'string' },
            line: { type: 'integer' },
            severity: { type: 'string', enum: ['high', 'med', 'low'] },
            detail: { type: 'string' },
          },
          required: ['title', 'detail'],
        },
      },
      preview: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          problems: { type: 'array', items: { type: 'string' } },
          screenshots: {
            type: 'array',
            items: {
              type: 'object',
              properties: { size: { type: 'string' }, path: { type: 'string' } },
              required: ['path'],
            },
          },
        },
        required: ['ok'],
      },
      visual: {
        type: 'object',
        properties: { ok: { type: 'boolean' }, differences: { type: 'array', items: { type: 'string' } } },
        required: ['ok'],
      },
    },
    additionalProperties: false,
  },
};

function engine(req, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    if (!SOCKET) return reject(new Error('STRUKT_ENGINE_SOCKET is not set'));
    const c = createConnection(SOCKET);
    let buf = '';
    const t = setTimeout(() => {
      c.destroy();
      reject(new Error('Strukt did not answer in time'));
    }, timeoutMs);
    c.on('connect', () =>
      c.write(`${JSON.stringify({ ...req, spaceId: SPACE, ...(CHECK ? { checkId: CHECK } : {}) })}\n`),
    );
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
      reject(e);
    });
  });
}

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);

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
        serverInfo: { name: 'strukt-space', version: '0.1.0' },
      },
    });
    // Which terminal this agent runs in, and whether another Strukt plugin started it for its own
    // task: Strukt's workflow follows only the workspace's own agent.
    engine({
      op: 'mcp.connected',
      terminal: process.env.ORCA_TERMINAL_HANDLE ?? null,
      task: process.env.STRUKT_TASK ?? null,
    }).catch(() => undefined);
  } else if (method === 'tools/list') send({ id, result: { tools: CHECK ? [REPORT] : TOOLS } });
  else if (method === 'tools/call') {
    try {
      const wait = params.name === 'ask_user' || params.name === 'wait_for_memory' ? 10 * 60_000 : 15_000;
      const result = await engine({ op: `tool.${params.name}`, args: params.arguments ?? {} }, wait);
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
