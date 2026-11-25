/**
 * Checking an ACP agent without spending tokens: start it, `initialize`, and optionally open one
 * session (`session/new`) and close it again. What it says (its name and version, protocol
 * version, sign-in methods, modes and models) is what its card and the release check show.
 * Never `session/prompt`: a prompt spends tokens.
 */
import { PROTOCOL_VERSION, RequestError, client, type AuthMethod } from '@agentclientprotocol/sdk/unstable';
import type { SecretSource } from '@strukt/providers';
import { cleanEnv, spawnAgent, type SpawnAgent } from './process';
import type { AcpAgentProfile } from './profile';
import { AUTH_REQUIRED, modelsOf } from './provider';

export interface AcpAuthMethodView {
  id: string;
  name: string;
  description: string | null;
  /** It signs in by running the agent in a terminal (D26.5). */
  terminal: boolean;
}

export interface AcpProbe {
  agent: { name: string; version: string } | null;
  protocolVersion: number;
  /** Strukt speaks this version. */
  supported: boolean;
  authMethods: AcpAuthMethodView[];
  /** The methods as the agent sent them: a terminal one carries its arguments. */
  methods: AuthMethod[];
  loadSession: boolean;
  resume: boolean;
  mcp: { http: boolean; sse: boolean };
  /** With a session: whether it opened one (false: it needs a sign-in), its modes and models. */
  session: { signedIn: boolean; modes: string[]; models: string[] } | null;
}

export interface ProbeOptions {
  secrets: SecretSource;
  /** The folder to start in (and open the session in). */
  cwd: string;
  baseEnv?: Readonly<Record<string, string | undefined>>;
  /** A Seatbelt profile to run it under. */
  sandboxProfile?: string;
  /** Also open one session and close it. Spends no tokens, but some agents keep it in their history. */
  session?: boolean;
  spawn?: SpawnAgent;
  timeoutMs?: number;
}

export const authMethodView = (m: AuthMethod): AcpAuthMethodView => ({
  id: m.id,
  name: m.name,
  description: m.description ?? null,
  terminal: 'type' in m && m.type === 'terminal',
});

export async function probeAcpAgent(profile: AcpAgentProfile, options: ProbeOptions): Promise<AcpProbe> {
  const env: Record<string, string> = { ...cleanEnv(options.baseEnv ?? process.env), ...profile.env };
  for (const [name, secret] of Object.entries(profile.secretEnv ?? {})) {
    const value = await options.secrets.get(secret);
    if (value) env[name] = value;
  }
  const proc = (options.spawn ?? spawnAgent)({
    command: profile.command,
    args: profile.args,
    cwd: options.cwd,
    env,
    ...(options.sandboxProfile ? { profile: options.sandboxProfile } : {}),
  });
  const exited = new Promise<never>((_, reject) => {
    proc.child.once('error', reject);
    proc.child.once('exit', (code) =>
      reject(
        new Error(
          `${profile.displayName} stopped (exit ${code})${proc.stderr().at(-1) ? `: ${proc.stderr().at(-1)}` : ''}.`,
        ),
      ),
    );
  });
  exited.catch(() => undefined);
  const conn = client({ name: 'strukt' })
    .onNotification('session/update', () => undefined)
    .onRequest('session/request_permission', () => ({ outcome: { outcome: 'cancelled' } }))
    .connect(proc.stream);
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(
      () => reject(new Error(`${profile.displayName} didn’t answer in time.`)),
      options.timeoutMs ?? 20_000,
    ).unref(),
  );
  const ask = <T>(p: Promise<T>) => Promise.race([p, exited, timeout]);
  try {
    const init = await ask(
      conn.agent.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true },
        clientInfo: { name: 'strukt', title: 'Strukt', version: '0.0.0' },
      }),
    );
    const caps = init.agentCapabilities ?? {};
    const result: AcpProbe = {
      agent: init.agentInfo
        ? { name: init.agentInfo.title ?? init.agentInfo.name, version: init.agentInfo.version }
        : null,
      protocolVersion: init.protocolVersion,
      supported: init.protocolVersion === PROTOCOL_VERSION,
      authMethods: (init.authMethods ?? []).map(authMethodView),
      methods: init.authMethods ?? [],
      loadSession: caps.loadSession === true,
      resume: Boolean(caps.sessionCapabilities?.resume),
      mcp: { http: caps.mcpCapabilities?.http === true, sse: caps.mcpCapabilities?.sse === true },
      session: null,
    };
    if (options.session && result.supported) {
      if (profile.authMethod && init.authMethods?.some((m) => m.id === profile.authMethod))
        await ask(conn.agent.request('authenticate', { methodId: profile.authMethod })).catch(
          () => undefined,
        );
      try {
        const s = await ask(conn.agent.request('session/new', { cwd: options.cwd, mcpServers: [] }));
        result.session = {
          signedIn: true,
          modes: (s.modes?.availableModes ?? []).map((m) => m.id),
          models: modelsOf(s).models.map((m) => m.id),
        };
        if (caps.sessionCapabilities?.close)
          await ask(conn.agent.request('session/close', { sessionId: s.sessionId })).catch(() => undefined);
      } catch (error) {
        if (error instanceof RequestError && error.code === AUTH_REQUIRED)
          result.session = { signedIn: false, modes: [], models: [] };
        else throw error;
      }
    }
    return result;
  } finally {
    conn.close();
    proc.stop();
  }
}

/**
 * The command a terminal sign-in method runs (D26.5): the agent's own command and arguments, then
 * the method's arguments, with the method's environment. It runs in Terminal, outside the
 * sandbox, only after you confirm. No secret is in it.
 */
export function terminalSignIn(
  profile: Pick<AcpAgentProfile, 'command' | 'args'>,
  method: AuthMethod,
): { command: string; args: string[]; env: Record<string, string> } {
  if (!('type' in method) || method.type !== 'terminal')
    throw new Error(`${method.name} doesn’t sign in in a terminal.`);
  return {
    command: profile.command,
    args: [...profile.args, ...(method.args ?? [])],
    env: { ...method.env },
  };
}
