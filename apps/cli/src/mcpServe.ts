/**
 * `strukt mcp-server serve` (D34.4): Strukt as an MCP server over stdio, for an agent outside
 * Strukt. It only forwards: the daemon decides what is on, which tools exist and what asks you
 * first (`outside.tools` and `outside.callTool`).
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';

/** The two daemon procedures it uses. */
export interface OutsideApi {
  outside: {
    tools: {
      query(): Promise<{ name: string; description: string; inputSchema: object; readOnly: boolean }[]>;
    };
    callTool: {
      mutate(input: {
        tool: string;
        args: Record<string, unknown>;
        agent?: string;
      }): Promise<{ text: string }>;
    };
  };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Serves Strukt's outside tools on `transport` until it closes. */
export async function serveMcp(api: OutsideApi, transport: Transport, version: string): Promise<Server> {
  const server = new Server({ name: 'strukt', version }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = await api.outside.tools.query();
    return {
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema as { type: 'object' },
        annotations: { readOnlyHint: t.readOnly },
      })),
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const agent = server.getClientVersion()?.name;
    try {
      const result = await api.outside.callTool.mutate({
        tool: request.params.name,
        args: request.params.arguments ?? {},
        ...(agent ? { agent: agent.slice(0, 100) } : {}),
      });
      return { content: [{ type: 'text', text: result.text }] };
    } catch (error) {
      return { content: [{ type: 'text', text: message(error) }], isError: true };
    }
  });
  await server.connect(transport);
  return server;
}
