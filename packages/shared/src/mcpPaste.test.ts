import { describe, expect, it } from 'vitest';
import { isPlaceholder, parsePastedConfig, shellWords } from './mcpPaste';

describe('a pasted MCP server config (UF-014)', () => {
  it('reads an mcpServers block and moves the key into a secret', () => {
    const { servers, problem } = parsePastedConfig(`{
      "mcpServers": {
        "resend": {
          "command": "npx",
          "args": ["-y", "resend-mcp"],
          "env": { "RESEND_API_KEY": "re_live_123", "SENDER_EMAIL_ADDRESS": "me@example.com" },
        }
      }
    }`);
    expect(problem).toBeNull();
    expect(servers).toEqual([
      {
        key: 'resend',
        displayName: 'Resend',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'resend-mcp'],
        url: '',
        env: [
          { name: 'RESEND_API_KEY', value: 're_live_123', secret: true },
          { name: 'SENDER_EMAIL_ADDRESS', value: 'me@example.com', secret: false },
        ],
        headers: [],
      },
    ]);
  });

  it('reads a remote server with a Bearer header, keeping the prefix apart and dropping placeholders', () => {
    const { servers } = parsePastedConfig(
      '"betterstack": { "type": "http", "url": "https://mcp.betterstack.com", "headers": { "Authorization": "Bearer <your-token>" } }',
    );
    expect(servers[0]).toMatchObject({
      key: 'betterstack',
      displayName: 'Betterstack',
      transport: 'http',
      url: 'https://mcp.betterstack.com',
      headers: [{ name: 'Authorization', value: '', secret: true, prefix: 'Bearer ' }],
    });
  });

  it('reads an add command with a transport, header and variables', () => {
    const http = parsePastedConfig(
      'claude mcp add --transport http resend https://mcp.resend.com/mcp --header "Authorization: Bearer re_abc"',
    ).servers[0];
    expect(http).toMatchObject({
      key: 'resend',
      transport: 'http',
      url: 'https://mcp.resend.com/mcp',
      headers: [{ name: 'Authorization', value: 're_abc', secret: true, prefix: 'Bearer ' }],
    });
    const local = parsePastedConfig(
      '$ claude mcp add resend -s user -e RESEND_API_KEY=re_xxxxxxxxx -- npx -y resend-mcp',
    ).servers[0];
    expect(local).toMatchObject({
      key: 'resend',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'resend-mcp'],
      env: [{ name: 'RESEND_API_KEY', value: '', secret: true }],
    });
    const json = parsePastedConfig(
      `claude mcp add-json linear '{"type":"http","url":"https://mcp.linear.app/mcp"}'`,
    ).servers[0];
    expect(json).toMatchObject({ key: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp' });
  });

  it('reads a command line with variables in front, and a bare address', () => {
    expect(parsePastedConfig('RESEND_API_KEY=re_1 npx -y resend-mcp@1.2').servers[0]).toMatchObject({
      key: 'resend-mcp',
      displayName: 'Resend',
      command: 'npx',
      args: ['-y', 'resend-mcp@1.2'],
      env: [{ name: 'RESEND_API_KEY', value: 're_1', secret: true }],
    });
    expect(parsePastedConfig('https://mcp.resend.com/mcp').servers[0]).toMatchObject({
      key: 'resend',
      transport: 'http',
    });
  });

  it('says plainly when nothing can be read', () => {
    expect(parsePastedConfig('{"hello": 1}').problem).toMatch(/needs a command or a url/);
    expect(parsePastedConfig('').servers).toEqual([]);
  });

  it('knows placeholders and splits like a shell', () => {
    for (const p of ['<key>', '${RESEND_API_KEY}', 'YOUR_API_KEY', 're_xxxxxxxx', 'your-token-here', '...'])
      expect(isPlaceholder(p)).toBe(true);
    expect(isPlaceholder('re_8Hf2kLm')).toBe(false);
    expect(shellWords(`a "b c" 'd e' f\\\n g`)).toEqual(['a', 'b c', 'd e', 'f', 'g']);
  });
});
