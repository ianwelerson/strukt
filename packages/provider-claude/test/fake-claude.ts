/**
 * The Claude provider on the scripted `claude` program (fixtures/fake-claude.mjs), and the
 * frames scenarios are written with. Used by the transport tests and the contract's scenarios.
 */
import { memorySecrets } from '@strukt/providers';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClaudeProvider } from '../src/index';

export const FAKE_CLAUDE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
chmodSync(FAKE_CLAUDE, 0o755);
export const FAKE_KEY = 'sk-ant-fake-0000';
export const MODEL = 'claude-sonnet-5-5';

export interface FakeClaudeReport {
  argv: string[];
  env: Record<string, string>;
  frames: { type: string; request?: { subtype?: string }; response?: Record<string, unknown> }[];
  exit: number | null;
}

/**
 * A provider whose sessions run the fake `claude` with `scenario`, in a folder of their own.
 * `signedOut` gives it no API key, so it fails before the program starts.
 */
export function fakeClaude(
  scenario: Record<string, unknown>,
  opts: { baseEnv?: Record<string, string>; signedOut?: boolean } = {},
) {
  const dir = mkdtempSync(path.join(tmpdir(), 'strukt-fake-claude-'));
  const scenarioPath = path.join(dir, 'scenario.json');
  const reportPath = path.join(dir, 'report.json');
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  const provider = createClaudeProvider({
    secrets: memorySecrets(opts.signedOut ? {} : { 'anthropic.apiKey': FAKE_KEY }),
    auth: () => ({ kind: 'api_key' }),
    executable: FAKE_CLAUDE,
    listModels: async () => null,
    baseEnv: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: dir,
      FAKE_CLAUDE_SCENARIO: scenarioPath,
      FAKE_CLAUDE_REPORT: reportPath,
      ...opts.baseEnv,
    },
    interruptTimeoutMs: 2_000,
  });
  return {
    provider,
    cwd: dir,
    report: () => JSON.parse(readFileSync(reportPath, 'utf8')) as FakeClaudeReport,
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Claude Code's first frame of a turn. */
export const init = {
  type: 'system',
  subtype: 'init',
  cwd: '/tmp',
  model: MODEL,
  tools: [],
  mcp_servers: [],
};

/** A turn's result frame. */
export const result = (more: Record<string, unknown> = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'Done.',
  duration_ms: 12,
  duration_api_ms: 10,
  num_turns: 1,
  stop_reason: 'end_turn',
  total_cost_usd: 0.001,
  usage: { input_tokens: 120, output_tokens: 30 },
  modelUsage: {
    [MODEL]: { inputTokens: 120, outputTokens: 30, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
  },
  permission_denials: [],
  ...more,
});

export const assistant = (content: unknown[], more: Record<string, unknown> = {}) => ({
  type: 'assistant',
  parent_tool_use_id: null,
  message: {
    id: 'msg_1',
    role: 'assistant',
    model: MODEL,
    content,
    usage: { input_tokens: 1, output_tokens: 1 },
  },
  ...more,
});

export const delta = (text: string) => ({
  type: 'stream_event',
  parent_tool_use_id: null,
  event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
});

/** Steps for a Bash call that waits for the session's answer to its permission request. */
export const askedTool = (id: string) => [
  { emit: assistant([{ type: 'tool_use', id, name: 'Bash', input: { command: 'rm -rf build' } }]) },
  {
    request: {
      subtype: 'can_use_tool',
      tool_name: 'Bash',
      input: { command: 'rm -rf build' },
      tool_use_id: id,
    },
    id: `ask-${id}`,
  },
  { await: 'control_response', id: `ask-${id}` },
];
