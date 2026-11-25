/**
 * An ACP agent as Strukt knows it before it runs: the command that starts it, its environment,
 * the Keychain entries that go in that environment, its state folder and skills target. Each
 * named agent (and each local command you add) is one profile on the same generic provider.
 */
import type {
  AgentCapabilities,
  AgentStateFolders,
  ExperimentalProvider,
  ProviderManifest,
  SkillsTarget,
} from '@strukt/providers';

export interface AcpAgentProfile {
  /** Lowercase letters, digits and dashes. */
  id: string;
  displayName: string;
  description?: string;
  /** The executable: a full path, or a name found on the PATH. */
  command: string;
  args: readonly string[];
  /** Plain values for its environment. Never secrets. */
  env?: Readonly<Record<string, string>>;
  /**
   * Variable → Keychain entry: read when the agent starts and put only in its environment, never
   * in its arguments or a file (D26.5).
   */
  secretEnv?: Readonly<Record<string, string>>;
  /** Sign in with this of the agent's `authMethods` before the first session, when it lists it. */
  authMethod?: string;
  /** Its state folder (D23.4), protected in the sandbox. */
  agentState?: AgentStateFolders;
  /** Where it reads skills (D23.5). Left out: it gets none. */
  skills?: SkillsTarget;
  /**
   * It may run commands and touch files itself instead of through Strukt's terminal and file
   * methods. Its card says so. True unless the agent is known to use Strukt's.
   */
  ownCommands?: boolean;
  /** Its version, when Strukt pins one. */
  version?: string;
}

/**
 * What every ACP agent can do through the generic provider: it asks through
 * `session/request_permission`, runs under Strukt's sandbox, reaches Strukt's tools over MCP and
 * gets the space tools. Its usage is estimated unless it reports its own.
 */
export function acpCapabilities(profile: Pick<AcpAgentProfile, 'skills' | 'ownCommands'>): AgentCapabilities {
  return {
    preToolHook: false,
    permissionCallback: true,
    fork: false,
    mcp: true,
    subagents: false,
    effort: false,
    contextUsage: true,
    compact: false,
    sendNow: false,
    sandbox: true,
    skills: Boolean(profile.skills?.folder || profile.skills?.roots),
    hostTools: true,
    estimatedUsage: true,
    spaceTools: true,
    ownCommands: profile.ownCommands !== false,
  };
}

/** The manifest an ACP agent registers with: experimental, never tested. */
export function acpManifest(profile: AcpAgentProfile, runtime: string): ProviderManifest<'agent'> {
  const secret = Object.values(profile.secretEnv ?? {})[0];
  return {
    kind: 'agent',
    id: profile.id,
    displayName: profile.displayName,
    description: profile.description ?? 'An agent through the Agent Client Protocol',
    auth: secret ? 'api_key' : 'cli',
    ...(secret ? { secret } : {}),
    tested: false,
    stability: 'experimental',
    runtime,
    ...(profile.version ? { version: profile.version } : {}),
    ...(profile.agentState ? { agentState: profile.agentState } : {}),
    ...(profile.skills ? { skills: profile.skills } : {}),
  };
}

export type AcpDefinition = ExperimentalProvider<'agent'> & { profile: AcpAgentProfile };
