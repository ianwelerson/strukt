import { memorySecrets, type AgentEvent } from '@strukt/providers';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createClaudeProvider } from '../src/index';

// F-SEC-1: MCP secrets must never reach the agent process's arguments, where any process of
// the user can read them with `ps`. This runs the real Agent SDK and Strukt's real spawn, with
// a fake `claude` that records what it was started with and then exits.

const HEADER_SECRET = 'hdr-secret-7f3a9c';
const ENV_SECRET = 'env-secret-51be20';

const dir = mkdtempSync(path.join(tmpdir(), 'strukt-argv-'));
const fake = path.join(dir, 'fake-claude.mjs');
writeFileSync(
  fake,
  `import { readFileSync, writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
const at = argv.lastIndexOf('--mcp-config');
let piped = null;
try { piped = at >= 0 && argv[at + 1].startsWith('/dev/fd/') ? readFileSync(argv[at + 1], 'utf8') : null; } catch {}
writeFileSync(process.env.FAKE_CLAUDE_OUT, JSON.stringify({ argv, env: process.env, piped }));
process.exit(1);
`,
);
chmodSync(fake, 0o755);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Seen {
  argv: string[];
  env: Record<string, string>;
  piped: string | null;
}

async function spawnSession(name: string, sandbox?: { profile: string }): Promise<Seen> {
  const out = path.join(dir, `${name}.json`);
  const provider = createClaudeProvider({
    secrets: memorySecrets({
      'anthropic.apiKey': 'sk-ant-test-0000',
      'mcp.docs.Authorization': HEADER_SECRET,
      'mcp.jira.JIRA_API_TOKEN': ENV_SECRET,
    }),
    executable: fake,
    baseEnv: { PATH: process.env.PATH, FAKE_CLAUDE_OUT: out },
    listModels: async () => null,
  });
  const session = provider.startSession({
    cwd: dir,
    model: 'claude-opus-5-5',
    ...(sandbox ? { sandbox } : {}),
    mcpServers: {
      jira: {
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'jira-mcp@1.0.0'],
        env: {},
        secretEnv: { JIRA_API_TOKEN: 'mcp.jira.JIRA_API_TOKEN' },
      },
      docs: {
        transport: 'http',
        url: 'https://docs.example.test/mcp',
        headers: {},
        secretHeaders: { Authorization: { secret: 'mcp.docs.Authorization', prefix: 'Bearer ' } },
      },
    },
  });
  session.send({ text: 'hi' });
  // The fake exits at once: the session ends with an error, which is expected here.
  const events: AgentEvent[] = [];
  for await (const e of session.events) events.push(e);
  await session.close();
  expect(existsSync(out)).toBe(true);
  return JSON.parse(readFileSync(out, 'utf8')) as Seen;
}

function expectNoSecretsInArgv(seen: Seen) {
  const argv = seen.argv.join(' ');
  expect(argv).not.toContain(HEADER_SECRET);
  expect(argv).not.toContain(ENV_SECRET);
  // Nor in the agent's own environment, which its shell would inherit.
  expect(JSON.stringify(seen.env)).not.toContain(HEADER_SECRET);
  expect(JSON.stringify(seen.env)).not.toContain(ENV_SECRET);
  // The servers still arrive, on the pipe.
  expect(argv).toContain('--mcp-config /dev/fd/3');
  const config = JSON.parse(seen.piped ?? '{}') as {
    mcpServers: Record<string, { env?: Record<string, string>; headers?: Record<string, string> }>;
  };
  expect(config.mcpServers.jira?.env?.JIRA_API_TOKEN).toBe(ENV_SECRET);
  expect(config.mcpServers.docs?.headers?.Authorization).toBe(`Bearer ${HEADER_SECRET}`);
}

describe('MCP secrets and the agent process', () => {
  // The pipe is a socket pair, which macOS opens through /dev/fd and Linux doesn't. Strukt ships on macOS only.
  it.runIf(process.platform === 'darwin')(
    'keeps secret headers and env values out of the argv of a session',
    async () => {
      expectNoSecretsInArgv(await spawnSession('plain'));
    },
    30_000,
  );

  it.runIf(process.platform === 'darwin')(
    'keeps them out of the argv of a sandboxed session',
    async () => {
      const seen = await spawnSession('sandboxed', { profile: '(version 1)\n(allow default)\n' });
      expectNoSecretsInArgv(seen);
    },
    30_000,
  );
});

// ADR 0028: an API source reaches the agent as a tool Strukt runs in its own process. The key
// lives in the engine (here, the tool's closure, as the host's Keychain read is); the agent
// process gets the tool's name and schema only.
describe('API sources and the agent process', () => {
  it('hands an API source over as an in-process tool: its key is in no argv, env or pipe', async () => {
    const API_KEY = 'an_live_key_9d8c7b6a';
    const out = path.join(dir, 'api-source.json');
    const provider = createClaudeProvider({
      secrets: memorySecrets({
        'anthropic.apiKey': 'sk-ant-test-0000',
        'mcp.analytics.header.Authorization': API_KEY,
      }),
      executable: fake,
      baseEnv: { PATH: process.env.PATH, FAKE_CLAUDE_OUT: out },
      listModels: async () => null,
    });
    const session = provider.startSession({
      cwd: dir,
      model: 'claude-opus-5-5',
      hostTools: {
        server: 'strukt',
        tools: [
          {
            name: 'api_analytics',
            description:
              'Analytics, an API source: Calls GET api.example.com/v1/stats. Strukt adds the sign-in itself.',
            input: z.object({ query: z.record(z.string(), z.string()).optional() }),
            readOnly: true,
            run: async () => ({ text: `rows (sent with ${API_KEY.length} characters of key)` }),
          },
        ],
      },
    });
    session.send({ text: 'hi' });
    for await (const _ of session.events) void _;
    await session.close();
    const seen = JSON.parse(readFileSync(out, 'utf8')) as Seen;
    const everything = JSON.stringify(seen);
    expect(everything).not.toContain(API_KEY);
    // The tool is Strukt's own, served in this process: only its name is in the arguments.
    expect(seen.argv).toContain('--allowedTools=mcp__strukt__api_analytics');
    expect(seen.piped).toBeNull();
  }, 30_000);
});
