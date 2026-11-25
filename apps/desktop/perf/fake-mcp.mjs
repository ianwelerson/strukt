#!/usr/bin/env node
// A small read-only MCP server over stdio for the budget tests and the soak: one tool that lists
// builds whose states change with every call, so a dashboard on it always has fresh rows. No
// dependencies and no network: newline-delimited JSON-RPC on stdin and stdout.
import { createInterface } from 'node:readline';

let calls = 0;
const TOOLS = [
  {
    name: 'list_builds',
    description: 'Lists the latest builds with their state.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number' } } },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
];

function builds(limit) {
  calls++;
  const states = ['passed', 'failed', 'running', 'passed'];
  return Array.from({ length: Math.min(50, Math.max(1, Number(limit) || 20)) }, (_, i) => ({
    id: `b${calls}-${i}`,
    title: `Build ${calls * 100 + i}`,
    state: states[(calls + i) % states.length],
    minutes: ((calls * 7 + i * 3) % 40) + 1,
    url: `https://example.com/builds/${calls}-${i}`,
  }));
}

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined) return; // a notification
  switch (msg.method) {
    case 'initialize':
      return send({
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'soak-builds', version: '1.0.0' },
        },
      });
    case 'ping':
      return send({ id: msg.id, result: {} });
    case 'tools/list':
      return send({ id: msg.id, result: { tools: TOOLS } });
    case 'tools/call':
      if (msg.params?.name !== 'list_builds')
        return send({ id: msg.id, error: { code: -32602, message: 'No such tool.' } });
      return send({
        id: msg.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ builds: builds(msg.params.arguments?.limit) }) }],
        },
      });
    default:
      return send({ id: msg.id, error: { code: -32601, message: `No method ${msg.method}.` } });
  }
});
