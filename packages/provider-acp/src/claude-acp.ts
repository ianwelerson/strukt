/**
 * The Claude ACP agent (D27.10): Claude Code through its official ACP adapter, run by the generic
 * provider as a check against an agent Strukt knows well. It is never offered in place of the
 * native Claude provider: it is not registered as an experimental integration, only checked by
 * the `claude-acp` release check and its replay.
 *
 * Licence: Apache-2.0 (checked on 2 December 2026, version 0.108.0).
 */
import { CLAUDE_AGENT_STATE } from '@strukt/policy';
import type { AcpAgentProfile } from './profile';

/** The adapter's npm package and the version this check was written against. */
export const CLAUDE_ACP_PACKAGE = '@agentclientprotocol/claude-agent-acp';
export const CLAUDE_ACP_VERSION = '0.108.0';
/** The command the package installs. */
export const CLAUDE_ACP_COMMAND = 'claude-agent-acp';

export function claudeAcpProfile(
  command = CLAUDE_ACP_COMMAND,
  args: readonly string[] = [],
): AcpAgentProfile {
  return {
    id: 'claude-acp',
    displayName: 'Claude through ACP',
    description: 'Claude Code through its ACP adapter, as a check of the generic provider',
    command,
    args,
    agentState: CLAUDE_AGENT_STATE,
    skills: { folder: { cliAgent: 'claude-code', global: '~/.claude/skills', repo: '.claude/skills' } },
    // Claude Code runs its own tools (Bash, Edit) after asking: they don't come to Strukt's terminal.
    ownCommands: true,
    version: CLAUDE_ACP_VERSION,
  };
}
