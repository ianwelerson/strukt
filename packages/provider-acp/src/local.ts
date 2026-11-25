/**
 * Local ACP commands (D26.6): an agent you installed yourself, added in Settings › Connections ›
 * Experimental integrations with its executable, arguments, a name and its state folder. Each is
 * an experimental agent on the generic provider, with the same checks and gaps as a named one.
 */
import type { SecretSource } from '@strukt/providers';
import type { ShimCommand } from '@strukt/providers/host-endpoint';
import { acpCapabilities, acpManifest, type AcpAgentProfile, type AcpDefinition } from './profile';
import { ACP_SDK, ACP_SDK_VERSION, createAcpProvider } from './provider';
import type { SpawnAgent } from './process';

/** A local ACP command as Strukt keeps it (the `experimental.acpAgents` setting), by id. */
export interface LocalAcpAgent {
  name: string;
  /** The executable's full path. */
  command: string;
  args: readonly string[];
  /** Its state folder (`~/.agent` or a full path), protected in the sandbox. */
  stateDir: string;
  /** The variable its key goes in, when it takes one. The key is in the Keychain. */
  keyEnv?: string;
}

/** The Keychain entry for a local agent's key. */
export const localAcpSecret = (id: string): string => `acp.${id}.key`;

/** Files in an agent's state folder that change how it behaves: read-only under the sandbox. */
export const LOCAL_AGENT_PROTECTED = [
  'config.json',
  'config.toml',
  'settings.json',
  'hooks',
  'rules',
  'skills',
  'agents',
  'AGENTS.md',
] as const;

export function localAcpProfile(id: string, agent: LocalAcpAgent): AcpAgentProfile {
  return {
    id,
    displayName: agent.name,
    description: 'A local command through the Agent Client Protocol',
    command: agent.command,
    args: [...agent.args],
    ...(agent.keyEnv ? { secretEnv: { [agent.keyEnv]: localAcpSecret(id) } } : {}),
    agentState: { dirs: [agent.stateDir], protected: [...LOCAL_AGENT_PROTECTED] },
    // Nothing is known about how it runs commands: its card says it may run them itself.
    ownCommands: true,
  };
}

export interface AcpDefinitionDeps {
  secrets: SecretSource;
  baseEnv?: Readonly<Record<string, string | undefined>>;
  shim?: ShimCommand;
  spawn?: SpawnAgent;
  clientVersion?: string;
}

/** An experimental definition for an ACP agent: built only when its switch turns on. */
export function acpDefinition(profile: AcpAgentProfile, deps: AcpDefinitionDeps): AcpDefinition {
  return {
    profile,
    manifest: acpManifest(profile, `${ACP_SDK} ${ACP_SDK_VERSION}`),
    capabilities: acpCapabilities(profile),
    create: () =>
      createAcpProvider({
        profile,
        secrets: deps.secrets,
        ...(deps.baseEnv ? { baseEnv: deps.baseEnv } : {}),
        ...(deps.shim ? { shim: deps.shim } : {}),
        ...(deps.spawn ? { spawn: deps.spawn } : {}),
        ...(deps.clientVersion ? { clientVersion: deps.clientVersion } : {}),
      }),
  };
}

export const localAcpDefinition = (
  id: string,
  agent: LocalAcpAgent,
  deps: AcpDefinitionDeps,
): AcpDefinition => acpDefinition(localAcpProfile(id, agent), deps);
