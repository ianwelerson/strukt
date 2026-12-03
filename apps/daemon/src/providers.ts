import {
  agentSdkVersion,
  CLAUDE_MODELS,
  CLAUDE_SKILLS_TARGET,
  usableModels,
  createClaudeProvider,
  createClaudeSmallModel,
  findClaude,
  type ClaudeAuth,
} from '@strukt/provider-claude';
import { createGitHubProvider, ghCliToken, ghGitProtocol, GITHUB_MANIFEST } from '@strukt/provider-github';
import { jiraDefinition } from '@strukt/provider-jira';
import { gitlabDefinition } from '@strukt/provider-gitlab';
import { codexDefinition } from '@strukt/provider-codex';
import { createLinearProvider, LINEAR_MANIFEST } from '@strukt/provider-linear';
import { CLAUDE_AGENT_STATE } from '@strukt/policy';
import {
  generatorDefinitions,
  type GeneratorConfig,
  type GeneratorId,
} from '@strukt/provider-openai-compatible';
import {
  CLAUDE_AGENT,
  claudeAccountAgent,
  claudeAccountLabel,
  claudeAccountOf,
  githubHostOf,
  type ClaudeAccount,
} from '@strukt/shared';
import {
  envSecrets,
  firstOf,
  type HostRepo,
  ProviderRegistry,
  type RepoRef,
  type ExperimentalProvider,
  type ModelPrice,
  SECRET_NAMES,
  type SmallModelProvider,
  type SecretSource,
  type SecretStore,
} from '@strukt/providers';
import {
  createFakeCodeHost,
  createFakeProvider,
  createFakeSmallModel,
  createFakeTracker,
  defaultFakeScript,
  DEMO_HOST,
  DEMO_HOST_ID,
  DEMO_OWNER,
  DEMO_TRACKER_ID,
  demoCodeHostOptions,
  demoItems,
  demoReply,
  type FakeScript,
} from '@strukt/providers/testing';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DAEMON_VERSION } from './build';

/** The scripted agent in demo mode: the default script's tool calls, with answers that read like work. */
const demoScript: FakeScript = async function* (turn) {
  let replaced = false;
  for await (const event of defaultFakeScript(turn)) {
    if (event.type === 'delta') continue;
    if (event.type === 'text' && !replaced) {
      replaced = true;
      const said = turn.message.text.replace(/<snapshot>[\s\S]*?<\/snapshot>\s*/g, '').trim();
      // A space's brief and folder, so each space answers about its own work. Home (only
      // Strukt's own tools) has no space and keeps the overview.
      const o = turn.session.options;
      const space = o.hostTools?.only ? '' : [o.instructions, o.cwd].filter(Boolean).join(' ');
      const reply = demoReply(said, space || undefined);
      for (const word of reply.split(/(?<= )/)) yield { type: 'delta', text: word };
      yield { type: 'text', text: reply };
      continue;
    }
    yield event;
  }
};

/** Built-in providers ship with Strukt and carry its version (D19.2). */
const BUILT_IN = { version: DAEMON_VERSION } as const;
/** Claude's state folder (protected in the sandbox, D23.4) and where it reads skills (D23.5). */
const CLAUDE_FOLDERS = { agentState: CLAUDE_AGENT_STATE, skills: CLAUDE_SKILLS_TARGET } as const;

/** What the Claude provider runs on: the Agent SDK it was shipped with. */
function claudeRuntime(): { runtime?: string } {
  const sdk = agentSdkVersion();
  return sdk ? { runtime: `Agent SDK ${sdk}` } : {};
}

export interface ProviderSetup {
  /** Where credentials come from. Default: environment variables (the app's Keychain later). */
  secrets?: SecretSource;
  /** Where sign-ins keep and refresh their tokens (the Keychain): Linear's OAuth. */
  store?: SecretStore;
  env?: Readonly<Record<string, string | undefined>>;
  /** Your choice in setup: an API key, or the Claude CLI you are signed in to. Read each time. */
  claudeMode?: () => 'api_key' | 'claude_cli';
  /** Whether automatic model choice is on (`ai.autoModel`). Read each time. */
  autoModel?: () => boolean;
  /** Demo mode: the folder of the seed's bare repos (`<folder>/remotes`), the demo host's repos. */
  demoRemotes?: string | null;
}

/** Whether the engine runs in demo mode: only the demo's providers, no real account anywhere. */
export const isDemo = (env: Readonly<Record<string, string | undefined>> = process.env): boolean =>
  env.STRUKT_DEMO === '1';

/** What `pnpm demo:seed` leaves in the data folder: where its bare repos are. */
export const DEMO_FILE = 'demo.json';

/** The demo's remotes folder from `<home>/demo.json`, or null when the seed didn't write one. */
export function demoRemotesIn(home: string): string | null {
  try {
    const { remotes } = JSON.parse(readFileSync(join(home, DEMO_FILE), 'utf8')) as { remotes?: unknown };
    return typeof remotes === 'string' && remotes.startsWith('/') ? remotes : null;
  } catch {
    return null;
  }
}

/** A name that is safe as one folder: no slashes, no dots in front. */
const SAFE_PART = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/;

/** The demo host's repos: the bare repos under `<remotes>/<owner>/<name>.git`, newest first. */
export function demoRepos(remotes: string | null): HostRepo[] {
  if (!remotes || !existsSync(remotes)) return [];
  const out: HostRepo[] = [];
  for (const owner of readdirSync(remotes, { withFileTypes: true })) {
    if (!owner.isDirectory() || !SAFE_PART.test(owner.name)) continue;
    for (const entry of readdirSync(join(remotes, owner.name), { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.endsWith('.git')) continue;
      const name = entry.name.slice(0, -'.git'.length);
      if (!SAFE_PART.test(name)) continue;
      const dir = join(remotes, owner.name, entry.name);
      let description: string | null = null;
      try {
        const text = readFileSync(join(dir, 'description'), 'utf8').trim();
        // git's own placeholder says nothing.
        if (text && !text.startsWith('Unnamed repository')) description = text;
      } catch {
        // No description.
      }
      out.push({
        host: DEMO_HOST_ID,
        owner: owner.name,
        name,
        description,
        private: true,
        fork: false,
        archived: false,
        url: `https://${DEMO_HOST}/${owner.name}/${name}`,
        defaultBranch: 'main',
        updatedAt: statSync(dir).mtimeMs,
      });
    }
  }
  return out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

/** Where a demo repo lives on disk, or null for a name that can't be one. */
function demoRepoPath(remotes: string | null, repo: { owner: string; name: string }): string | null {
  if (!remotes || !SAFE_PART.test(repo.owner) || !SAFE_PART.test(repo.name)) return null;
  return join(remotes, repo.owner, `${repo.name}.git`);
}

/**
 * How Claude is reached now: Bedrock or Vertex from the environment the daemon starts with, else
 * your choice in setup. The Claude CLI is used only when it is on your PATH.
 */
export function claudeAuthNow(
  env: Readonly<Record<string, string | undefined>>,
  mode: 'api_key' | 'claude_cli' = 'api_key',
): ClaudeAuth {
  const fromEnv = claudeAuthFrom(env);
  if (fromEnv.kind !== 'api_key' || mode !== 'claude_cli') return fromEnv;
  const executable = findClaude(env.PATH ?? '');
  return executable ? { kind: 'claude_cli', executable } : fromEnv;
}

/** How Claude is reached, from the environment the daemon starts with. */
export function claudeAuthFrom(env: Readonly<Record<string, string | undefined>>): ClaudeAuth {
  if (env.CLAUDE_CODE_USE_BEDROCK === '1')
    return {
      kind: 'bedrock',
      region: env.AWS_REGION ?? 'us-east-1',
      ...(env.AWS_PROFILE ? { profile: env.AWS_PROFILE } : {}),
      // An inference profile's prefix (`us.anthropic.`), when the account needs one.
      ...(env.STRUKT_BEDROCK_MODEL_PREFIX ? { modelPrefix: env.STRUKT_BEDROCK_MODEL_PREFIX } : {}),
    };
  if (env.CLAUDE_CODE_USE_VERTEX === '1' && env.ANTHROPIC_VERTEX_PROJECT_ID)
    return {
      kind: 'vertex',
      projectId: env.ANTHROPIC_VERTEX_PROJECT_ID,
      region: env.CLOUD_ML_REGION ?? 'global',
    };
  return { kind: 'api_key' };
}

/** Environment variables that can hold secrets when the daemon is run by hand. */
export const SECRET_ENV: Record<string, string> = {
  [SECRET_NAMES.anthropicApiKey]: 'ANTHROPIC_API_KEY',
  [SECRET_NAMES.linearApiKey]: 'LINEAR_API_KEY',
  [SECRET_NAMES.githubToken]: 'GITHUB_TOKEN',
  [SECRET_NAMES.gitlabToken]: 'GITLAB_TOKEN',
};

/**
 * Code hosts and trackers. GitHub is always registered so remotes are recognized offline; it
 * signs in with a saved token or the GitHub CLI's login when it is first used.
 */
export function registerWorkProviders(
  registry: ProviderRegistry,
  secrets: SecretSource,
  env: Readonly<Record<string, string | undefined>>,
  store?: SecretStore,
): void {
  // A GitHub Enterprise server: its API root names the host the GitHub CLI signs in to.
  const githubHost = githubHostOf(env.STRUKT_GITHUB_API_URL);
  registry.register(
    { ...GITHUB_MANIFEST, ...BUILT_IN },
    createGitHubProvider({
      secrets: firstOf(secrets, ghCliToken({ host: githubHost })),
      host: githubHost,
      gitProtocol: ghGitProtocol({ host: githubHost }),
      ...(env.STRUKT_GITHUB_API_URL ? { apiUrl: env.STRUKT_GITHUB_API_URL } : {}),
    }),
  );
  registry.register(
    { ...LINEAR_MANIFEST, ...BUILT_IN },
    createLinearProvider({
      secrets,
      ...(store ? { store } : {}),
      ...(env.STRUKT_LINEAR_CLIENT_ID ? { oauthClientId: env.STRUKT_LINEAR_CLIENT_ID } : {}),
      ...(env.STRUKT_LINEAR_API_URL ? { apiUrl: env.STRUKT_LINEAR_API_URL } : {}),
    }),
  );
}

/**
 * Demo mode's tracker and code host, kept in memory and filled with a sample team's work (see
 * demo-data.ts). Connect them like any provider (`connections connect --method none`).
 */
export function registerDemoProviders(
  registry: ProviderRegistry,
  now = Date.now(),
  remotes: string | null = null,
): void {
  registry.register(
    {
      kind: 'tracker',
      id: DEMO_TRACKER_ID,
      displayName: 'Tracker (demo)',
      description: 'Sample issues for trying Strukt: statuses, relations and comments',
      auth: 'none',
      authMethods: ['none'],
      tested: true,
      ...BUILT_IN,
    },
    createFakeTracker({
      id: DEMO_TRACKER_ID,
      displayName: 'Tracker (demo)',
      baseUrl: 'https://tracker.harbor.example',
      account: 'you@harbor.example',
      items: demoItems(now),
    }),
  );
  registry.register(
    {
      kind: 'code_host',
      id: DEMO_HOST_ID,
      displayName: 'Code host (demo)',
      description: 'Sample repos and PRs for trying Strukt',
      auth: 'none',
      authMethods: ['none'],
      tested: true,
      ...BUILT_IN,
    },
    demoCodeHost(now, remotes),
  );
}

/**
 * The demo's code host: its PRs in memory, and the seed's bare repos as the repos you can reach,
 * so Add a project lists, clones and creates repos without leaving the Mac.
 */
function demoCodeHost(now: number, remotes: string | null) {
  const host = createFakeCodeHost({
    ...demoCodeHostOptions(now),
    orgs: [DEMO_OWNER],
    repos: [],
    cloneUrlOf: (repo: RepoRef) =>
      demoRepoPath(remotes, repo) ?? `https://${DEMO_HOST}/${repo.owner}/${repo.name}.git`,
    makeRepo: (repo) => {
      const dir = demoRepoPath(remotes, repo);
      if (!dir) throw new Error('The demo has no folder for new repos. Run pnpm demo:seed again.');
      mkdirSync(join(dir, '..'), { recursive: true });
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', dir], { stdio: 'ignore' });
      return dir;
    },
  });
  return { ...host, listRepos: () => Promise.resolve(demoRepos(remotes)) };
}

/**
 * The AI providers the daemon offers. `STRUKT_FAKE_AGENT=1` swaps Claude for the scripted fake,
 * so the app can be run and tested without spending tokens. `STRUKT_DEMO=1` does too, and offers
 * only the demo tracker and code host: GitHub and Linear are never registered, so nothing reaches
 * a real account (not even the GitHub CLI's login).
 */
export function createProviders(setup: ProviderSetup = {}): ProviderRegistry {
  const env = setup.env ?? process.env;
  const registry = new ProviderRegistry();
  if (env.STRUKT_FAKE_AGENT === '1' || env.STRUKT_DEMO === '1') {
    const fake = createFakeProvider({
      id: 'claude',
      displayName: 'Fake Claude',
      chunkDelayMs: 40,
      // The demo names Claude's real models and reports usage like real work, so screens read true.
      ...(env.STRUKT_DEMO === '1'
        ? {
            script: demoScript,
            models: usableModels(CLAUDE_MODELS, null),
            baseContext: 24_000,
            usageScale: 30,
          }
        : {}),
      // Takes MCP servers and skills like Claude does, so the app hands them over.
      capabilities: { mcp: true, skills: true },
    });
    const small = createFakeSmallModel();
    registry.register(
      {
        kind: 'agent',
        id: 'claude',
        displayName: env.STRUKT_DEMO === '1' ? 'Claude' : 'Fake Claude',
        auth: 'none',
        tested: true,
        ...BUILT_IN,
        ...CLAUDE_FOLDERS,
      },
      fake,
    );
    registry.register(
      {
        kind: 'small_model',
        id: small.id,
        displayName: small.displayName,
        agent: 'claude',
        auth: 'none',
        tested: true,
        ...BUILT_IN,
      },
      small,
    );
    if (isDemo(env)) registerDemoProviders(registry, Date.now(), setup.demoRemotes ?? null);
    else registerWorkProviders(registry, setup.secrets ?? envSecrets(env, SECRET_ENV), env, setup.store);
    return registry;
  }
  const secrets = setup.secrets ?? envSecrets(env, SECRET_ENV);
  const claude = createClaudeProvider({
    secrets,
    auth: () => claudeAuthNow(env, setup.claudeMode?.()),
    baseEnv: env,
  });
  registry.register(
    {
      kind: 'agent',
      id: 'claude',
      displayName: 'Claude',
      auth: 'api_key',
      tested: true,
      ...BUILT_IN,
      ...CLAUDE_FOLDERS,
      ...claudeRuntime(),
    },
    claude,
  );
  const small = createClaudeSmallModel({
    secrets,
    auth: () => claudeAuthNow(env, setup.claudeMode?.()),
    baseEnv: env,
    // Automatic model choice: small calls take the newest small model the account has.
    auto: () => setup.autoModel?.() ?? false,
    models: () => claude.models(),
  });
  registry.register(
    {
      kind: 'small_model',
      id: small.id,
      displayName: small.displayName,
      // Claude's small model: small calls use it while Claude is the default agent.
      agent: 'claude',
      auth: 'api_key',
      tested: true,
      ...BUILT_IN,
    },
    small,
  );
  registerWorkProviders(registry, secrets, env, setup.store);
  return registry;
}

/** What the text generators read when they are on (D24): settings, the Keychain, the price table. */
export interface ExperimentalSetup {
  secrets: SecretSource;
  /** A generator's address and model (`ai.generators`), read on each call. */
  generatorConfig: (id: GeneratorId) => GeneratorConfig;
  /** The price table (D24.4). */
  price?: (model: string, provider?: string) => ModelPrice | undefined;
  /** The registry, so a failed generator call can go to Claude's small model (D24.3). */
  registry: ProviderRegistry;
  /** GitLab's address (`gitlab.url`), read on each call. Default: gitlab.com. */
  gitlabUrl?: () => string;
  /** The engine's environment, for the agents it starts. Default: the process's. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Strukt's version, which Codex hears in `initialize`. */
  clientVersion?: string;
}

/** Claude's small model, while it is registered: where a text generator's failed call goes. */
export function claudeSmallIn(registry: ProviderRegistry): SmallModelProvider | undefined {
  const m = registry.list('small_model').find((x) => x.agent === CLAUDE_AGENT);
  return m ? registry.find('small_model', m.id) : undefined;
}

/**
 * Registers a provider for each other Claude account (D22.3) and drops the ones removed: `claude:<id>`,
 * "Claude (Work)", with the account's own Claude Code folder and Keychain entries. A plan account
 * runs Strukt's own Claude Code with its Connect Claude token (no CLI login of its own), so it
 * reaches Claude through `claude_cli` only when the CLI is found, like the main account. With the
 * fake agent (tests, demo) each account is a fake of its own.
 */
export function syncClaudeAccounts(
  registry: ProviderRegistry,
  accounts: readonly ClaudeAccount[],
  setup: {
    secrets: SecretSource;
    /** Each account's folder, made if missing. */
    folder: (id: string) => string;
    env?: Readonly<Record<string, string | undefined>>;
  },
): void {
  const env = setup.env ?? process.env;
  const fake = env.STRUKT_FAKE_AGENT === '1' || env.STRUKT_DEMO === '1';
  const wanted = new Set(accounts.map((a) => claudeAccountAgent(a.id)));
  for (const m of registry.list('agent'))
    if (claudeAccountOf(m.id) && !wanted.has(m.id)) registry.unregister('agent', m.id);
  for (const account of accounts) {
    const id = claudeAccountAgent(account.id);
    const displayName = claudeAccountLabel(account.name);
    registry.unregister('agent', id);
    const provider = fake
      ? createFakeProvider({ id, displayName, models: usableModels(CLAUDE_MODELS, null), takeOver: false })
      : createClaudeProvider({
          secrets: setup.secrets,
          baseEnv: env,
          account: { id: account.id, name: account.name, configDir: setup.folder(account.id) },
          auth: (): ClaudeAuth => {
            if (account.auth === 'api_key') return { kind: 'api_key' };
            const executable = findClaude(env.PATH ?? '');
            return { kind: 'claude_cli', executable: executable ?? 'claude' };
          },
        });
    registry.register(
      {
        kind: 'agent',
        id,
        displayName,
        auth: account.auth === 'api_key' ? 'api_key' : 'cli',
        tested: false,
        ...BUILT_IN,
      },
      provider,
    );
  }
}

/**
 * The experimental integrations this build has (ADR 0034). Each joins the registry only while its
 * switch is on, and only where it is safe to run. The text generators for small calls ship (D24),
 * Jira as a tracker, which connects with its site, email and an API token from the Keychain,
 * GitLab as a code host, and Codex (D25), priced from the same price list. Local ACP agents come
 * from their own setting (D26.6). The sample agent is a fake for tests and the app's sample data,
 * and never registers here.
 */
export function experimentalProviders(setup: ExperimentalSetup): readonly ExperimentalProvider[] {
  const price = setup.price;
  return [
    ...generatorDefinitions({
      secrets: setup.secrets,
      config: setup.generatorConfig,
      ...(price ? { price } : {}),
      fallback: () => claudeSmallIn(setup.registry),
    }),
    jiraDefinition({ secrets: setup.secrets }),
    gitlabDefinition({ secrets: setup.secrets, baseUrl: setup.gitlabUrl ?? (() => 'https://gitlab.com') }),
    codexDefinition({
      secrets: setup.secrets,
      baseEnv: setup.env ?? process.env,
      ...(setup.clientVersion ? { clientVersion: setup.clientVersion } : {}),
      ...(price ? { price: (model: string) => price(model, 'openai') } : {}),
    }),
  ];
}
