import { describe, expect, it } from 'vitest';
import { createMcpCms, type Mapping } from '../src';

describe('a CMS through MCP', () => {
  it('maps staging, preview tokens and the publish to-do onto the confirmed tools', async () => {
    const calls: [string, Record<string, unknown>][] = [];
    const mapping: Mapping = {
      category: 'cms',
      actions: {
        previewToken: { tool: 'get_preview_token', args: { space: '{{workspace}}' } },
        publishTodo: { tool: 'list_drafts', args: { space: '{{workspace}}' } },
      },
    };
    const cms = createMcpCms({
      id: 'mcp-cms',
      displayName: 'Content',
      mapping,
      call: async (tool, args) => {
        calls.push([tool, args]);
        return tool === 'get_preview_token'
          ? { isError: false, text: '{"token":" tok-1 "}' }
          : {
              isError: false,
              text: '{"stories":[{"name":"Pricing","url":"https://cms.example/s/1"},{"slug":"faq"}]}',
            };
      },
    });
    expect([...cms.capabilities]).toEqual(['previewToken', 'publishTodo']);
    expect(await cms.previewToken!('release-12')).toBe('tok-1');
    expect(await cms.publishTodo!('release-12')).toEqual([
      { name: 'Pricing', url: 'https://cms.example/s/1' },
      { name: 'faq' },
    ]);
    expect(calls).toEqual([
      ['get_preview_token', { space: 'release-12' }],
      ['list_drafts', { space: 'release-12' }],
    ]);
    await expect(cms.stage!('release-12', 'x')).rejects.toThrow(/no tool mapped/);
  });
});
