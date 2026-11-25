/**
 * A sample experimental agent for tests and the app's sample data (ADR 0034). It is a scripted
 * fake: it never reaches a service and is never registered in a real build.
 */
import type { AgentCapabilities, AgentStateFolders } from './agent';
import type { ExperimentalProvider } from './experimental';
import { createFakeProvider, type FakeProvider, type FakeProviderOptions } from './fake-agent';

export const SAMPLE_EXPERIMENTAL_ID = 'sample-agent';

/**
 * The sample's state folder (D23.4), shaped like a real agent's: it writes sessions there, and its
 * config, hooks, rules and skills stay read-only under Strukt's sandbox.
 */
export const SAMPLE_AGENT_STATE: AgentStateFolders = {
  dirs: ['~/.sample-agent'],
  protected: ['config.toml', 'hooks', 'rules', 'skills', 'AGENTS.md'],
  envVar: 'SAMPLE_AGENT_HOME',
};

/**
 * What the sample can do: it asks before tools through a callback but has no sandbox and only
 * estimates its usage, so it runs in Home and read-only reviews and never in a space.
 */
export const SAMPLE_EXPERIMENTAL_CAPABILITIES: AgentCapabilities = {
  preToolHook: false,
  permissionCallback: true,
  fork: false,
  mcp: false,
  subagents: false,
  effort: false,
  contextUsage: true,
  compact: false,
  sendNow: false,
  sandbox: false,
  skills: false,
  hostTools: true,
  estimatedUsage: true,
};

/**
 * The sample as an experimental definition. `created` counts how often it was built, so tests can
 * check that a switched-off provider is never started.
 */
export function createSampleExperimentalAgent(
  options: Partial<Pick<FakeProviderOptions, 'id' | 'displayName' | 'script'>> & {
    capabilities?: Partial<AgentCapabilities>;
  } = {},
): ExperimentalProvider<'agent'> & { created: FakeProvider[] } {
  const id = options.id ?? SAMPLE_EXPERIMENTAL_ID;
  const displayName = options.displayName ?? 'Sample agent';
  const capabilities = { ...SAMPLE_EXPERIMENTAL_CAPABILITIES, ...options.capabilities };
  const created: FakeProvider[] = [];
  return {
    manifest: {
      kind: 'agent',
      id,
      displayName,
      description: 'A scripted agent for trying experimental integrations',
      auth: 'none',
      tested: false,
      stability: 'experimental',
      agentState: SAMPLE_AGENT_STATE,
    },
    capabilities,
    created,
    create() {
      const provider = createFakeProvider({
        id,
        displayName,
        capabilities,
        takeOver: false,
        ...(options.script ? { script: options.script } : {}),
      });
      created.push(provider);
      return provider;
    },
  };
}
