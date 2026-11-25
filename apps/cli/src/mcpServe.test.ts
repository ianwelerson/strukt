import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { serveMcp, type OutsideApi } from './mcpServe';

describe('strukt mcp-server serve', () => {
  it("forwards tools and calls to the daemon, with the agent's name", async () => {
    const calls: unknown[] = [];
    const api: OutsideApi = {
      outside: {
        tools: {
          query: async () => [
            {
              name: 'spaces_list',
              description: 'List spaces.',
              inputSchema: { type: 'object', properties: {} },
              readOnly: true,
            },
          ],
        },
        callTool: {
          mutate: async (input) => {
            calls.push(input);
            if (input.tool === 'nope') throw new Error('Strukt has no tool nope for outside agents.');
            return { text: '[]' };
          },
        },
      },
    };
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    const server = await serveMcp(api, serverSide, '0.0.0-test');
    const client = new Client({ name: 'outside-agent', version: '1.0.0' });
    await client.connect(clientSide);

    const { tools } = await client.listTools();
    expect(tools).toMatchObject([{ name: 'spaces_list', annotations: { readOnlyHint: true } }]);
    expect(await client.callTool({ name: 'spaces_list', arguments: {} })).toMatchObject({
      content: [{ type: 'text', text: '[]' }],
    });
    expect(calls).toEqual([{ tool: 'spaces_list', args: {}, agent: 'outside-agent' }]);
    expect(await client.callTool({ name: 'nope', arguments: {} })).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'Strukt has no tool nope for outside agents.' }],
    });
    await client.close();
    await server.close();
  });
});
