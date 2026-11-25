import { describe, expect, it } from 'vitest';
import { mcpOriginOf, mcpPublisherLine, mcpPublisherNote, type McpOrigin } from './mcpOfficial';

const neon: McpOrigin = {
  official: true,
  service: 'Neon',
  publisher: 'Neon',
  gateway: false,
  basis: 'known',
};
const repo = 'https://github.com/neondatabase/mcp-server-neon';

describe('the publisher note', () => {
  it('says the service publishes its own server, with its source', () => {
    expect(mcpPublisherLine(neon, repo)).toBe(
      'Published by Neon itself. Source: github.com/neondatabase/mcp-server-neon',
    );
    expect(mcpPublisherLine(neon)).toBe('Published by Neon itself.');
  });

  it('says a server tied to a service runs through someone else', () => {
    const o = mcpOriginOf({
      registryName: 'io.github.someone/neon',
      urls: ['https://mcp.neon.tech/mcp'],
      repository: 'https://github.com/someone/neon',
    });
    expect(mcpPublisherLine(o, 'https://github.com/someone/neon')).toBe(
      'Runs through someone on GitHub, not Neon. Check its repository before you connect: github.com/someone/neon',
    );
  });

  it('names only the publisher of a server tied to no known service', () => {
    const o = mcpOriginOf({
      service: 'Neon',
      registryName: 'io.usefulapi/neon-crm',
      title: 'Neon CRM MCP by usefulapi',
      urls: ['https://neon-crm.usefulapi.io/mcp'],
    });
    expect(o).toMatchObject({ official: false, service: null, publisher: 'usefulapi.io' });
    expect(mcpPublisherLine(o)).toBe(
      'Published by usefulapi.io. It lists no repository, so check who publishes it before you connect.',
    );
  });

  it('keeps the repository apart for the app to link, and drops one not on https', () => {
    expect(mcpPublisherNote(neon, repo)).toEqual({
      who: 'Published by Neon itself.',
      next: 'Source:',
      repository: repo,
    });
    expect(mcpPublisherNote(null, 'git@github.com:x/y.git').repository).toBeNull();
    expect(mcpPublisherLine(null)).toBe(
      'Strukt can’t tell who publishes it. It lists no repository, so check who publishes it before you connect.',
    );
  });

  it('has no semicolons or middle dots', () => {
    for (const line of [mcpPublisherLine(neon, repo), mcpPublisherLine(null), mcpPublisherLine(neon)])
      expect(line).not.toMatch(/[;·]/);
  });
});
