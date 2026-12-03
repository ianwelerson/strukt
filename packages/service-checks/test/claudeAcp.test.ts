/**
 * The Claude ACP check (D27.10) on the adapter's replay: starting it and opening a session pass
 * with no tokens, and the turn is skipped in a read-only run (it spends tokens: the owner's go).
 */
import { memorySecretStore } from '@strukt/providers';
import { claudeAcpProfile } from '@strukt/provider-acp';
import { REPLAY_ACP_AGENT } from '@strukt/provider-acp/testing';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeAcpCheck, findClaudeAcp, runCheck } from '../src';

const REPLAY = path.join(
  import.meta.dirname,
  '..',
  '..',
  'provider-acp',
  'test',
  'replays',
  'claude-agent-acp-0.108.0.ndjson',
);

describe('the claude-acp check', () => {
  it('is not checked when the adapter isn’t installed', async () => {
    expect(findClaudeAcp(undefined, '/nowhere')).toBeNull();
    expect(findClaudeAcp('/opt/acp/dist/index.js', '')?.args).toEqual(['/opt/acp/dist/index.js']);
    const r = await runCheck(claudeAcpCheck({ secrets: memorySecretStore(), path: '/nowhere' }));
    expect(r.status).toBe('not_checked');
    expect(r.note).toMatch(/claude-agent-acp/);
  });

  it('starts it and opens a session on its replay, and skips the turn that spends tokens', async () => {
    const profile = {
      ...claudeAcpProfile(process.execPath, [REPLAY_ACP_AGENT]),
      env: { REPLAY_FILE: REPLAY },
    };
    const r = await runCheck(claudeAcpCheck({ secrets: memorySecretStore(), profile }), { readOnly: true });
    expect(r.steps.map((s) => [s.name, s.status])).toEqual([
      ['Make a space', 'passed'],
      ['Start and initialize', 'passed'],
      ['Open a session', 'passed'],
      ['One read-only turn', 'skipped'],
    ]);
    expect(r.steps[1]!.detail).toContain('Claude Agent 0.108.0, protocol 1');
    expect(r.steps[2]!.detail).toContain('asks in default, read-only in plan');
    expect(r.status).toBe('partial');
  });
});
