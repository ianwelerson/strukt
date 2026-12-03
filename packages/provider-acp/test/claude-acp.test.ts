/**
 * D27.10: the generic provider against a replay of the Claude ACP agent (recorded from
 * `@agentclientprotocol/claude-agent-acp` 0.108.0: initialize, session/new and session/close, no
 * prompt, no tokens). Paths and ids are redacted.
 */
import { memorySecretStore, type AgentEvent } from '@strukt/providers';
import { collectUntil } from '@strukt/providers/contract';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { claudeAcpProfile } from '../src/claude-acp';
import { classifyMode } from '../src/permit';
import { probeAcpAgent } from '../src/probe';
import { createAcpProvider } from '../src/provider';
import { readReplay, REPLAY_ACP_AGENT, replaySteps } from '../src/testing';

const REPLAY = path.join(import.meta.dirname, 'replays', 'claude-agent-acp-0.108.0.ndjson');
const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'acp-replay-')));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

const profile = () => ({
  ...claudeAcpProfile(process.execPath, [REPLAY_ACP_AGENT]),
  env: { REPLAY_FILE: REPLAY },
});

describe('the Claude ACP agent, replayed', () => {
  it('has every recorded request answered', () => {
    // The probe's session, then one through the provider, which switches it to asking.
    expect(replaySteps(readReplay(REPLAY)).map((s) => s.method)).toEqual([
      'initialize',
      'session/new',
      'session/close',
      'initialize',
      'session/new',
      'session/set_mode',
      'session/close',
    ]);
  });

  it('is never registered as an agent Strukt offers: its profile says it runs commands itself', () => {
    const p = claudeAcpProfile();
    expect(p.ownCommands).toBe(true);
    expect(p.agentState?.dirs).toContain('~/.claude');
  });

  it('probes it: name, version, sign-in, sessions and models', async () => {
    const r = await probeAcpAgent(profile(), {
      secrets: memorySecretStore(),
      cwd,
      baseEnv: { PATH: process.env.PATH },
      session: true,
    });
    expect(r).toMatchObject({
      agent: { name: 'Claude Agent', version: '0.108.0' },
      supported: true,
      loadSession: true,
      resume: true,
      mcp: { http: true, sse: true },
      session: { signedIn: true, models: ['default', 'opus', 'fable', 'sonnet', 'haiku'] },
    });
    expect(r.session!.modes.map((id) => classifyMode({ id, name: id }))).toEqual([
      'ask',
      'auto',
      'read-only',
      'auto',
      'unrestricted',
    ]);
  });

  it('opens a session through the generic provider in its asking mode and learns its models', async () => {
    const provider = createAcpProvider({
      profile: profile(),
      secrets: memorySecretStore(),
      baseEnv: { PATH: process.env.PATH },
    });
    const session = provider.startSession({ cwd, model: 'default' });
    const seen = await collectUntil(
      session.events[Symbol.asyncIterator](),
      (e: AgentEvent) => e.type === 'session' || e.type === 'error',
      15_000,
    );
    expect(seen.at(-1)).toEqual({ type: 'session', sessionId: 'session-1', model: 'default' });
    // 0.108 opens sessions in Auto, where Claude decides: the provider switched it to Manual,
    // which asks.
    expect((await provider.models()).map((m) => m.id)).toEqual([
      'default',
      'opus',
      'fable',
      'sonnet',
      'haiku',
    ]);
    await session.close();
  });
});
