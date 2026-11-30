import type { AgentRuntimeOptions, SessionPurpose } from '@strukt/core';
import {
  agentShellEnv,
  agentStateFor,
  branchesOf,
  branchOnRemote,
  claudeAccountState,
  claudeAgentState,
  gitDirsOf,
  guardTool,
  prepareToolCaches,
  projectScripts,
  sandboxAvailable,
  sandboxedCommand,
  sandboxProfile,
  sshConfigIncludes,
  turboCacheEnv,
  type PolicyContext,
} from '@strukt/policy';
import type { LocalCiRequest } from '@strukt/verify';
import type { PermitVerdict, ToolCall } from '@strukt/providers';
import { claudeAccountOf, type AutonomyLevel, type RequestRule } from '@strukt/shared';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { claudeAuthNow } from './providers';

export interface AgentSandboxSetup {
  /** Strukt's data folder: denied to agents. */
  struktHome: string;
  home?: string;
  env?: Readonly<Record<string, string | undefined>>;
  /** Default: on where `sandbox-exec` exists, unless STRUKT_AGENT_SANDBOX=0. */
  enabled?: boolean;
  /** Check every tool call with the policy guard (D7.2, D7.5). Default true. */
  guard?: boolean;
  /** The space's requests that create real data, refused for the agent (D14.4). */
  realData?: (spaceId: string) => readonly RequestRule[];
  /** The space's reference copies (beside its worktree): the agent may write there too. */
  referenceCopies?: (spaceId: string) => readonly string[];
  /** What you allowed for good in the space's project, read at each call (R3-99c). */
  alwaysAllow?: (spaceId: string) => readonly string[];
  /** The space's approval level (ADR 0058), read at each call so a change counts at once. */
  autonomy?: (spaceId: string) => AutonomyLevel;
  /** Your choice in setup: an API key, or the Claude CLI you are signed in to. Read each session. */
  claudeMode?: () => 'api_key' | 'claude_cli';
  /**
   * Where other Claude accounts keep their Claude Code folders (D22.3). A session on one gets its
   * own folder back from the data folder, never another's, and no Keychain.
   */
  claudeAccountsDir?: string;
  /**
   * Where a space's sessions on the main Claude account keep their own Claude Code folder, one per
   * space (`CLAUDE_CONFIG_DIR`, ADR 0075). Your ~/.claude and ~/.claude.json stay out of a session's
   * reach, so an agent can't change what your own `claude` runs or trusts. Unset keeps the old
   * shared folder, with the risky keys of ~/.claude.json put back after each turn.
   */
  claudeSpacesDir?: string;
  /**
   * Strukt's folder for package-manager and build caches (docs/security/tool-caches.md). With
   * it, sessions get the caches' variables and may write there. Default: none.
   */
  toolCaches?: string;
  /**
   * Your login shell's variables (`loginShellVars`), read at each session: agents' shells start
   * from them, without credentials (agentShellEnv), like the editor's terminal does.
   */
  shellEnv?: () => Readonly<Record<string, string>> | null;
}

/**
 * Your terminal's variables for a sandboxed process, without credentials. The engine's PATH stays:
 * it already starts with your login shell's.
 */
function terminalVars(
  shellEnv: AgentSandboxSetup['shellEnv'],
  env: Readonly<Record<string, string | undefined>>,
  sshAgent: boolean,
): Record<string, string> {
  const vars = agentShellEnv({ shellEnv: shellEnv?.() ?? null, daemonEnv: env, sshAgent });
  delete vars.PATH;
  return vars;
}

/** Tools that change files: never in a Code Review session, even one allowed to run tests. */
const FILE_WRITES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/**
 * The policy guard for one space's session, as the runtime's tool requirement wants it. Code Review's
 * sessions run in review mode (read-only in the checkout); with tests allowed they may also run
 * the project's own scripts, but still never edit a file.
 */
export function spaceGuard(
  space: { worktreePath: string; branch: string; base: string },
  purpose: SessionPurpose,
  setup: {
    struktHome: string;
    home: string;
    realData?: readonly RequestRule[];
    /** What you allowed for good in this project, read at each call. */
    alwaysAllow?: () => readonly string[];
    /** The space's approval level, read at each call. Default: Ask often. */
    autonomy?: () => AutonomyLevel;
  },
): (call: ToolCall) => PermitVerdict {
  const ctx: PolicyContext = {
    mode: purpose === 'ask' ? 'ask' : purpose === 'review' ? 'review' : 'space',
    spaceRoot: space.worktreePath,
    branch: space.branch,
    protectedBranches: [space.base],
    struktHome: setup.struktHome,
    home: setup.home,
    // Pushes go through Strukt (spaces.push), so a raw push never needs this to be true.
    checksPassed: false,
    notesDir: path.join(space.worktreePath, '.strukt', 'local', 'notes'),
    scripts: projectScripts(space.worktreePath),
    ...(setup.realData?.length ? { realData: setup.realData } : {}),
    // Read only when a level asks whether a rewrite would touch pushed commits.
    branchPushed: () => branchOnRemote(space.worktreePath, space.branch),
  };
  return (call) => {
    if (purpose === 'review_tests' && FILE_WRITES.has(call.tool))
      return { decision: 'deny', reason: 'Review sessions never change files.' };
    // Review sessions never take an always-allow: they're read-only, and not yours to widen.
    const always = purpose === 'review' || purpose === 'review_tests' ? [] : (setup.alwaysAllow?.() ?? []);
    // Review sessions are read-only: no level widens them.
    const autonomy =
      purpose === 'review' || purpose === 'review_tests' ? 'light' : (setup.autonomy?.() ?? 'light');
    const d = guardTool(call.tool, call.input, { ...ctx, alwaysAllow: always, autonomy });
    if (d.verdict === 'allow') return { decision: 'allow' };
    const reason = d.reason ?? 'Strukt’s guard stopped this.';
    if (d.verdict === 'deny') return { decision: 'deny', reason };
    return {
      decision: 'ask',
      reason,
      ...(d.alwaysAllow && purpose !== 'review' && purpose !== 'review_tests'
        ? { alwaysAllow: d.alwaysAllow }
        : {}),
    };
  };
}

/**
 * Every agent session runs under the OS sandbox (D7.7): writes only in the space, its git
 * branch, temp folders and the agent's own state; Strukt's data, SSH keys, cloud credentials
 * and the Keychain out of reach.
 */
export function agentSessionSetup(setup: AgentSandboxSetup): AgentRuntimeOptions['sessionSetup'] {
  const env = setup.env ?? process.env;
  const enabled = setup.enabled ?? (sandboxAvailable() && env.STRUKT_AGENT_SANDBOX !== '0');
  const guard = setup.guard ?? true;
  if (!enabled && !guard) return undefined;
  const home = setup.home ?? homedir();
  return (space, purpose, agent) => {
    if (!space.worktreePath) return {};
    const account = claudeAccountOf(agent?.id);
    // Another account signs in with its own key or token in its env: no cloud files, no Keychain.
    const auth = account ? ({ kind: 'api_key' } as const) : claudeAuthNow(env, setup.claudeMode?.());
    // Bedrock and Vertex sign in with the cloud account's files. The agent program needs them.
    const readableSecrets =
      auth.kind === 'bedrock'
        ? [path.join(home, '.aws')]
        : auth.kind === 'vertex'
          ? [path.join(home, '.config/gcloud')]
          : [];
    const worktreePath = space.worktreePath;
    const guarded = guard
      ? {
          guard: spaceGuard({ ...space, worktreePath }, purpose, {
            struktHome: setup.struktHome,
            home,
            ...(setup.realData ? { realData: setup.realData(space.id) } : {}),
            ...(setup.alwaysAllow ? { alwaysAllow: () => setup.alwaysAllow!(space.id) } : {}),
            ...(setup.autonomy ? { autonomy: () => setup.autonomy!(space.id) } : {}),
          }),
        }
      : {};
    if (!enabled) return guarded;
    // A review runs in a review checkout, not a space: its id names no space, and it is read-only.
    const review = purpose === 'review' || purpose === 'review_tests';
    // A review checkout is detached: nothing there is committed, so no branch is writable.
    const git = review ? null : gitDirsOf(worktreePath);
    // Written again for each session, so the npmrc copy follows your ~/.npmrc.
    const caches = setup.toolCaches ? prepareToolCaches(setup.toolCaches, home) : null;
    // Your terminal's variables and SSH agent, then Strukt's own on top (ADR 0056).
    // A review is someone else's code: it gets no SSH agent to sign in with as you.
    const terminal = terminalVars(setup.shellEnv, env, !review);
    // The main account's sessions get a folder of their own for this space (ADR 0075).
    const spaceFolder =
      !account && !agent?.agentState && setup.claudeSpacesDir
        ? prepareSpaceClaudeFolder(home, path.join(setup.claudeSpacesDir, space.id), worktreePath)
        : null;
    return {
      ...guarded,
      sandbox: {
        env: {
          ...terminal,
          ...caches?.env,
          ...turboCacheEnv(worktreePath),
          ...(spaceFolder ? { CLAUDE_CONFIG_DIR: spaceFolder } : {}),
        },
        profile: sandboxProfile({
          spaceRoot: space.worktreePath,
          struktHome: setup.struktHome,
          home,
          readableSecrets,
          // No session reaches the Keychain service: a space signs in with the Connect Claude token
          // in its environment (ADR 0020), so code it runs can't ask for Strukt's items.
          ...(review ? { sshAgent: false } : {}),
          // The agent's own state folder: another Claude account's own (D22.3), else the
          // manifest's (D23.4), else Claude's.
          agentState:
            account && setup.claudeAccountsDir
              ? claudeAccountState(home, path.join(setup.claudeAccountsDir, account))
              : spaceFolder
                ? claudeAccountState(home, spaceFolder)
                : agent?.agentState
                  ? agentStateFor(agent.agentState, home, env)
                  : claudeAgentState(home),
          ...(setup.referenceCopies && !review
            ? { allowedWrites: [...setup.referenceCopies(space.id)] }
            : {}),
          // New branches are fine; the ones there now stay as they are.
          ...(git ? { git: { ...git, branch: space.branch, otherBranches: branchesOf(git.commonDir) } } : {}),
          ...(caches ? { toolCaches: caches } : {}),
          ...(terminal.SSH_AUTH_SOCK ? { sshAgentSocket: terminal.SSH_AUTH_SOCK } : {}),
          sshIncludes: sshConfigIncludes(home),
        }),
      },
    };
  };
}

export interface ChecksSandboxSetup {
  /** Strukt's data folder: denied to the checks. */
  struktHome: string;
  home?: string;
  env?: Readonly<Record<string, string | undefined>>;
  /** Default: on where `sandbox-exec` exists, unless STRUKT_AGENT_SANDBOX=0. */
  enabled?: boolean;
  /** The space's reference copies, by the space the checks run for. */
  referenceCopies?: (spaceId: string) => readonly string[];
  /** Strukt's folder for package-manager and build caches, as for agents. */
  toolCaches?: string;
  /** Your login shell's variables, as for agents. Checks get no SSH agent. */
  shellEnv?: () => Readonly<Record<string, string>> | null;
}

/**
 * The local checks (D10.2) run the space's own code, which the agent wrote: a test or a
 * package.json script could read SSH keys or post the Keychain's tokens anywhere. So they run
 * under the agent's sandbox (D19.4), with no agent state, the space's git folders writable only
 * for objects and its own worktree, and nothing in reach the agent couldn't reach itself.
 * Returns `wrap` for `createLocalCi`, or undefined when the sandbox is off.
 */
export function checksSandbox(
  setup: ChecksSandboxSetup,
):
  | ((
      req: LocalCiRequest,
      argv: readonly string[],
    ) => { command: string; args: string[]; env?: Record<string, string> })
  | undefined {
  const processEnv = setup.env ?? process.env;
  const enabled = setup.enabled ?? (sandboxAvailable() && processEnv.STRUKT_AGENT_SANDBOX !== '0');
  if (!enabled) return undefined;
  const home = setup.home ?? homedir();
  return (req, argv) => {
    const git = gitDirsOf(req.cwd);
    const caches = setup.toolCaches ? prepareToolCaches(setup.toolCaches, home) : null;
    const profile = sandboxProfile({
      spaceRoot: req.cwd,
      struktHome: setup.struktHome,
      home,
      ...(req.spaceId && setup.referenceCopies
        ? { allowedWrites: [...setup.referenceCopies(req.spaceId)] }
        : {}),
      ...(git ? { git } : {}),
      ...(caches ? { toolCaches: caches } : {}),
      sshIncludes: sshConfigIncludes(home),
    });
    const env = {
      ...terminalVars(setup.shellEnv, processEnv, false),
      ...caches?.env,
      ...turboCacheEnv(req.cwd),
    };
    return {
      ...sandboxedCommand(profile, argv[0]!, argv.slice(1)),
      ...(Object.keys(env).length ? { env } : {}),
    };
  };
}

/** What a space's Claude folder gets from your ~/.claude at each start: instructions and tools, never settings. */
const COPIED_FROM_HOME = ['CLAUDE.md', 'agents', 'commands', 'skills'] as const;

/**
 * A space's own Claude Code folder for the main account (ADR 0075). At each session start it gets a
 * fresh copy of your CLAUDE.md, agents, commands and skills (one way: nothing goes back), and, the
 * first time, this worktree's earlier sessions, so a space started before keeps resuming. Your
 * settings, hooks, MCP servers and folder trust aren't copied: Strukt's pinned settings apply.
 */
export function prepareSpaceClaudeFolder(home: string, folder: string, worktreePath: string): string {
  const own = path.join(home, '.claude');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const name of COPIED_FROM_HOME) {
    const from = path.join(own, name);
    const to = path.join(folder, name);
    try {
      rmSync(to, { recursive: true, force: true });
      if (existsSync(from)) cpSync(from, to, { recursive: true, dereference: true });
    } catch {
      // A file that can't be copied leaves the session without it, never without its folder.
    }
  }
  // Claude Code keeps a folder's sessions under projects/, named after the path with every
  // character but letters and digits as "-".
  const sessions = path.join('projects', worktreePath.replace(/[^a-zA-Z0-9]/g, '-'));
  const earlier = path.join(own, sessions);
  const here = path.join(folder, sessions);
  try {
    if (!existsSync(here) && existsSync(earlier)) cpSync(earlier, here, { recursive: true });
  } catch {
    // Earlier sessions are a convenience: a new one starts without them.
  }
  return folder;
}
