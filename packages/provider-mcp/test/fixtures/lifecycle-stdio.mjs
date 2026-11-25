#!/usr/bin/env node
// A small MCP server over stdio for the lifecycle tests: `ping` answers, `crash` ends the process
// the way a server that crashes does. It checks LIFECYCLE_TOKEN against the one it expects.
// No dependencies and no network: newline-delimited JSON-RPC on stdin and stdout.
import { createInterface } from 'node:readline';

const TOOLS = [
  {
    name: 'ping',
    description: 'Answers pong.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  { name: 'crash', description: 'Ends the server.', inputSchema: { type: 'object', properties: {} } },
];

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const authorized = () =>
  !process.env.EXPECT_TOKEN || process.env.LIFECYCLE_TOKEN === process.env.EXPECT_TOKEN;

createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined) return;
  switch (msg.method) {
    case 'initialize':
      return send({
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: {
            name: 'lifecycle',
            version: '1.0.0',
            description: 'A server for the lifecycle tests.',
          },
        },
      });
    case 'tools/list':
      if (!authorized()) return send({ id: msg.id, error: { code: 401, message: 'Unauthorized' } });
      return send({ id: msg.id, result: { tools: TOOLS } });
    case 'tools/call':
      if (msg.params?.name === 'crash') process.exit(1);
      return send({ id: msg.id, result: { content: [{ type: 'text', text: 'pong' }] } });
    default:
      return send({ id: msg.id, error: { code: -32601, message: 'No such method.' } });
  }
});
