import {
  createSdkMcpServer,
  tool,
  type McpSdkServerConfigWithInstance,
} from '@anthropic-ai/claude-agent-sdk';
import type { HostToolSet } from '@strukt/providers';
import { z } from 'zod';

/** The name Claude sees a host tool by: `mcp__<server>__<tool>`. */
export const hostToolName = (server: string, name: string) => `mcp__${server}__${name}`;

/**
 * Strukt's own tools (Home's, made from the router) as an in-process MCP server. Read tools
 * are marked read-only; the rest only ever make a confirmation card, so all of them may run
 * without Claude's own permission prompt.
 */
export function hostToolServer(set: HostToolSet): {
  server: McpSdkServerConfigWithInstance;
  allowed: string[];
} {
  const tools = set.tools.map((t) =>
    tool(
      t.name,
      t.description,
      t.input instanceof z.ZodObject ? (t.input.shape as z.ZodRawShape) : {},
      async (args: Record<string, unknown>) => {
        try {
          const out = await t.run(args);
          return {
            content: [{ type: 'text' as const, text: out.text }],
            ...(out.isError ? { isError: true } : {}),
          };
        } catch (error) {
          return {
            content: [
              { type: 'text' as const, text: error instanceof Error ? error.message : String(error) },
            ],
            isError: true,
          };
        }
      },
      { annotations: { readOnlyHint: t.readOnly } },
    ),
  );
  return {
    server: createSdkMcpServer({ name: set.server, version: '1', tools }),
    allowed: set.tools.map((t) => hostToolName(set.server, t.name)),
  };
}
