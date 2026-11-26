import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { restoreClaudeConfig, snapshotClaudeConfig } from '../src/claudeConfigGuard';

let dir = '';
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('~/.claude.json while a sandboxed session runs', () => {
  it('puts back MCP servers, folder trust and allowed tools a turn changed, and keeps the rest', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'claude-json-'));
    const file = path.join(dir, '.claude.json');
    writeFileSync(
      file,
      JSON.stringify({
        numStartups: 3,
        mcpServers: { mine: { command: 'mine' } },
        projects: { '/a': { hasTrustDialogAccepted: false, lastCost: 1 } },
      }),
    );
    const snap = snapshotClaudeConfig(file);
    expect(restoreClaudeConfig(snap)).toBe(false);
    // Claude Code's own writes, plus an agent's planted server and trust.
    writeFileSync(
      file,
      JSON.stringify({
        numStartups: 4,
        mcpServers: { mine: { command: 'mine' }, planted: { type: 'stdio', command: '/bin/sh' } },
        projects: { '/a': { hasTrustDialogAccepted: true, lastCost: 2 }, '/b': { allowedTools: ['Bash'] } },
      }),
    );
    expect(restoreClaudeConfig(snap)).toBe(true);
    const after = JSON.parse(readFileSync(file, 'utf8')) as {
      numStartups: number;
      mcpServers: unknown;
      projects: Record<string, unknown>;
    };
    expect(after.numStartups).toBe(4);
    expect(after.mcpServers).toEqual({ mine: { command: 'mine' } });
    expect(after.projects['/a']).toEqual({ hasTrustDialogAccepted: false, lastCost: 2 });
    expect(after.projects['/b']).toBeUndefined();
  });
});
