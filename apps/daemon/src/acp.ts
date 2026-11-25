/**
 * Local ACP commands in the engine (D26.5, D26.6): what core's local agents need from a process
 * that can run programs. Each agent becomes a definition on the generic ACP provider. Adding one
 * checks its executable and state folder. Checking it starts it under the sandbox and reads its
 * `initialize` (no tokens). Signing in opens Terminal with the agent's own sign-in method,
 * outside the sandbox, after your confirm (ADR 0050).
 */
import type { AcpCheckResult, AcpHooks, LocalAcpAgentConfig } from '@strukt/core';
import {
  localAcpDefinition,
  localAcpProfile,
  probeAcpAgent,
  runSignInInTerminal,
  terminalSignIn,
  type OpenTerminal,
  type SpawnAgent,
} from '@strukt/provider-acp';
import { agentStateFor, sandboxAvailable, sandboxProfile } from '@strukt/policy';
import type { SecretSource } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { accessSync, constants, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

export interface AcpEngineSetup {
  secrets: SecretSource;
  /** Strukt's data folder: denied to the agent while it is checked. */
  struktHome: string;
  env?: Readonly<Record<string, string | undefined>>;
  home?: string;
  clientVersion?: string;
  /** Default: on where sandbox-exec exists. */
  sandbox?: boolean;
  /** Tests: start agents and open Terminal without the real thing. */
  spawn?: SpawnAgent;
  openTerminal?: OpenTerminal;
}

const isExecutable = (file: string) => {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The executable's full path: as given when it is one, else the first on the PATH. */
export function resolveExecutable(command: string, pathVar: string): string | null {
  if (command.includes('/')) {
    const full = path.resolve(command.startsWith('~/') ? path.join(homedir(), command.slice(2)) : command);
    return path.isAbsolute(command) || command.startsWith('~/') ? (isExecutable(full) ? full : null) : null;
  }
  for (const dir of pathVar.split(':').filter(Boolean)) {
    const full = path.join(dir, command);
    if (isExecutable(full)) return full;
  }
  return null;
}

export function acpHooks(setup: AcpEngineSetup): AcpHooks {
  const env = setup.env ?? process.env;
  const home = setup.home ?? homedir();
  const sandbox = setup.sandbox ?? sandboxAvailable();
  const deps = {
    secrets: setup.secrets,
    baseEnv: env,
    ...(setup.spawn ? { spawn: setup.spawn } : {}),
    ...(setup.clientVersion ? { clientVersion: setup.clientVersion } : {}),
  };

  /** Starts the agent in a scratch folder under the sandbox and reads `initialize`. */
  async function probe(id: string, agent: LocalAcpAgentConfig) {
    const profile = localAcpProfile(id, agent);
    const cwd = mkdtempSync(path.join(tmpdir(), 'strukt-acp-check-'));
    try {
      const sandboxed = sandbox
        ? sandboxProfile({
            spaceRoot: cwd,
            struktHome: setup.struktHome,
            home,
            agentState: agentStateFor(profile.agentState!, home, env),
          })
        : undefined;
      return await probeAcpAgent(profile, {
        secrets: setup.secrets,
        cwd,
        baseEnv: env,
        ...(sandboxed ? { sandboxProfile: sandboxed } : {}),
        ...(setup.spawn ? { spawn: setup.spawn } : {}),
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }

  return {
    define: (id, agent) => localAcpDefinition(id, agent, deps),

    validate(agent) {
      const command = resolveExecutable(agent.command, env.PATH ?? '');
      if (!command)
        throw new StruktError(
          'NOT_FOUND',
          `There is no program Strukt can run at ${agent.command}. Give the full path of the agent you installed.`,
        );
      try {
        const dir = agentStateFor({ dirs: [agent.stateDir], protected: [] }, home, env).dirs?.[0];
        mkdirSync(dir!, { recursive: true });
      } catch (error) {
        if (error instanceof StruktError) throw error;
        throw new StruktError(
          'INVALID_INPUT',
          `Use a folder of the agent’s own for its state, like ~/.my-agent: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return { command };
    },

    async check(id, agent): Promise<AcpCheckResult> {
      try {
        const r = await probe(id, agent);
        return {
          id,
          ok: r.supported,
          agent: r.agent,
          protocolVersion: r.protocolVersion,
          authMethods: r.authMethods,
          problem: r.supported
            ? null
            : `${agent.name} speaks version ${r.protocolVersion} of the protocol. Strukt speaks 1.`,
        };
      } catch (error) {
        return {
          id,
          ok: false,
          agent: null,
          protocolVersion: null,
          authMethods: [],
          problem: error instanceof Error ? error.message : String(error),
        };
      }
    },

    async signIn(id, agent, methodId) {
      const r = await probe(id, agent);
      const method = r.methods.find((m) => m.id === methodId);
      if (!method) throw new StruktError('NOT_FOUND', `${agent.name} has no sign-in called ${methodId}.`);
      let command;
      try {
        command = terminalSignIn(localAcpProfile(id, agent), method);
      } catch {
        throw new StruktError('INVALID_INPUT', `${method.name} doesn’t sign in in a terminal.`);
      }
      await runSignInInTerminal(command, agent.name, setup.openTerminal);
      return { command: [command.command, ...command.args].join(' ') };
    },
  };
}
