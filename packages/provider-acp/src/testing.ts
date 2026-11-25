/** The fake ACP agent and a profile that starts it, for tests in any package. */
import path from 'node:path';
import type { AcpAgentProfile } from './profile';

/** The fake agent's file: Node runs it as is. */
export const FAKE_ACP_AGENT = path.join(import.meta.dirname, 'fake-acp-agent.ts');

/** A profile for the fake agent, run with this process's Node. */
export function fakeAcpProfile(extra: Partial<AcpAgentProfile> = {}): AcpAgentProfile {
  return {
    id: 'fake-acp',
    displayName: 'Fake ACP agent',
    command: process.execPath,
    args: [FAKE_ACP_AGENT],
    agentState: { dirs: ['~/.fake-acp'], protected: ['config.json', 'hooks', 'skills'] },
    ...extra,
  };
}

/** The replay agent's file: it plays back a recorded ACP agent from `REPLAY_FILE`. */
export const REPLAY_ACP_AGENT = path.join(import.meta.dirname, 'replay-agent.ts');
export { readReplay, replaySteps, type ReplayStep } from './replay-agent';
