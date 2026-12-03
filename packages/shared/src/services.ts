/**
 * The services Strukt works with and how well each is checked. One list, read by the user guide
 * (docs/user/services.md, written by `pnpm docs:generate`), the website's compatibility section
 * (apps/site) and the release checks. tooling/test/services.test.ts fails when they drift.
 */

export const SERVICE_STATUSES = ['tested', 'works', 'experimental', 'unsupported'] as const;
export type ServiceStatus = (typeof SERVICE_STATUSES)[number];

/**
 * What each status is called everywhere: the website, the user guide and Settings › Connections.
 * The id `tested` keeps its rule (a contract suite and a release check); people read "Ready".
 */
export const SERVICE_STATUS_LABELS: Record<ServiceStatus, string> = {
  tested: 'Ready',
  works: 'Works, not tested',
  experimental: 'Experimental',
  unsupported: 'Not supported',
};

export const SERVICE_STATUS_NOTES: Record<ServiceStatus, string> = {
  tested: 'checked against the real service before every release.',
  works: 'expected to work, with no release checks yet.',
  experimental: 'early, off by default, not checked on release.',
  unsupported: 'not available yet.',
};

/** The groups services are listed in, in order, with notes the services page adds under each. */
export const SERVICE_GROUPS = [
  {
    id: 'agent',
    label: 'AI agents',
    notes: [
      'On Bedrock and Vertex, small calls (handovers, titles, PR descriptions) use the same cloud account as chats. They go through Strukt’s own copy of Claude Code.',
      'On Bedrock, Strukt asks for each model by its Bedrock name, like `anthropic.claude-opus-5-5`. If your account reaches Claude through a cross-region inference profile, set `STRUKT_BEDROCK_MODEL_PREFIX` in the engine’s environment, for example to `us.anthropic.`. Vertex takes the usual names.',
      'An agent that speaks the Agent Client Protocol and that you installed yourself is added in Settings › Connections › Experimental integrations › Add an ACP agent: its program, arguments, a name and its state folder, and its key if it takes one (kept in the Keychain). Check starts it and shows how it signs in, with no tokens spent. A sign-in that runs in a terminal opens Terminal, outside Strukt’s sandbox, after you confirm. In a session its commands and file changes go through Strukt’s guard and sandbox, and its questions about tools become approval cards.',
    ],
  },
  {
    id: 'code_host',
    label: 'Code hosts',
    notes: [
      'For GitHub Enterprise, start Strukt with `STRUKT_GITHUB_API_URL` set to your server’s API root, like `https://code.example.com/api/v3`. Strukt then reads remotes, the GitHub CLI login and its sign-in command on that server’s host.',
      'GitLab is an experimental code host. Turn it on in Settings › Connections › Experimental integrations, then connect it with a personal access token that has the api scope. For your own GitLab server, give its https address there too. A merge request is a PR in Strukt: it opens as a draft (its title starts with Draft:), and its checks are the jobs of its latest pipeline.',
    ],
  },
  { id: 'tracker', label: 'Trackers', notes: [] },
  {
    id: 'text_generator',
    label: 'Text generators',
    notes: [
      'Text generators answer small calls (titles, summaries, handovers) instead of the default agent’s small model. Turn one on in Settings › Connections › Experimental integrations, then choose it in Settings › AI › Small calls. When it fails, the call goes to Claude while Claude is connected.',
      'Models on your Mac cost nothing. Others are priced from LiteLLM’s public price list (MIT licence), read once a day while a generator or Codex is on and never offline or in low-bandwidth mode. A model the list doesn’t know shows Unknown price.',
    ],
  },
] as const satisfies readonly { id: string; label: string; notes: readonly string[] }[];
export type ServiceGroup = (typeof SERVICE_GROUPS)[number]['id'];

/** The release checks that exist (packages/service-checks). */
export const SERVICE_CHECK_IDS = [
  'claude',
  'claude-cli',
  'claude-acp',
  'codex',
  'openai',
  'openrouter',
  'ollama',
  'lm-studio',
  'openai-compatible',
  'github',
  'linear',
  'linear-mcp',
] as const;
export type ServiceCheckId = (typeof SERVICE_CHECK_IDS)[number];

/**
 * How a claim about a service is known (the evidence rule): a run against the real service,
 * tests with fakes only, nothing yet, or a run that waits on credentials or an approval only
 * the owner can give. Only `verified_real` lets a service be Ready (decision 20).
 */
export const EVIDENCE_STATUSES = [
  'verified_real',
  'verified_mocks',
  'not_tested',
  'needs_credentials',
] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];

export interface ServiceEvidence {
  status: EvidenceStatus;
  /** The run, in a few words: the command, or what it waits on. */
  run: string;
  /** The day of the run, YYYY-MM-DD. */
  at: string;
}

export interface ServiceEntry {
  /** Stable id, lowercase with dashes. */
  id: string;
  group: ServiceGroup;
  /** The service as people know it. */
  name: string;
  /** Extra words after the name ("with an Anthropic API key"), when one service connects in several ways. */
  via?: string;
  /** How you connect it, from your side. Empty when it isn't supported. */
  connects: string;
  status: ServiceStatus;
  /** One or two letters for the website's badge. No logo files are copied. */
  mark: string;
  /**
   * The provider package whose tests run its kind's contract suite (Ready services only), and
   * the release check that runs against the real service. A service that isn't Ready may name its
   * check before the check has passed against the real service: it moves to Ready only then.
   */
  provider?: string;
  check?: ServiceCheckId;
  /** What the status rests on. A Ready service needs `verified_real`. */
  evidence?: ServiceEvidence;
  /**
   * Experimental only: not built yet. The user guide lists it as not built, and the website and
   * the app leave it out until it ships, so nothing promises what isn't there.
   */
  planned?: boolean;
}

export const SERVICES: readonly ServiceEntry[] = [
  {
    id: 'claude-api-key',
    group: 'agent',
    name: 'Claude',
    via: 'with an Anthropic API key',
    connects: 'Setup’s AI provider step',
    status: 'works',
    mark: 'C',
    check: 'claude',
    evidence: {
      status: 'needs_credentials',
      run: 'pnpm release:services --only claude with ANTHROPIC_API_KEY. No key was in the environment',
      at: '2026-11-09',
    },
  },
  {
    id: 'claude-cli',
    group: 'agent',
    name: 'Claude',
    via: 'through your Claude CLI login',
    connects: 'Setup’s AI provider step, with `claude` signed in, then Connect Claude for spaces',
    status: 'tested',
    mark: 'C',
    provider: 'provider-claude',
    check: 'claude-cli',
    evidence: {
      status: 'verified_real',
      run: 'WS16 on the owner’s app with Connect Claude: pnpm release:services --only claude-cli passed all 5 steps. On Haiku, a space read a file and edited one (shown in AI changes), AI mode, the project chat, Home, a Linear MCP tool in a space, three spaces at once, and an engine restart mid-turn that resumed',
      at: '2026-11-09',
    },
  },
  {
    id: 'claude-cloud',
    group: 'agent',
    name: 'Claude',
    via: 'on Amazon Bedrock or Google Vertex',
    connects: 'Environment variables the engine starts with',
    status: 'works',
    mark: 'C',
  },
  // Experimental integrations (ADR 0034): off by default, never Ready until a release check passes.
  {
    id: 'codex',
    group: 'agent',
    name: 'Codex',
    via: 'through its app-server',
    connects: 'The Codex CLI and an OpenAI API key, in Settings › Connections › Experimental integrations',
    status: 'experimental',
    mark: 'Cx',
    check: 'codex',
    evidence: {
      status: 'verified_mocks',
      run: 'the contract suite on a fake app-server and a replay, a real sandbox-exec run with a stub, in packages/provider-codex. The codex check waits for a lent account',
      at: '2026-12-02',
    },
  },
  {
    id: 'acp-agents',
    group: 'agent',
    name: 'Other agents',
    via: 'through the Agent Client Protocol',
    connects: 'A local command you installed',
    status: 'experimental',
    mark: 'AC',
    // The generic provider's check runs against Claude Code's ACP adapter (D27.10).
    check: 'claude-acp',
    evidence: {
      status: 'verified_mocks',
      run: 'the fake ACP agent and a replay of the Claude ACP adapter (initialize and a session, no prompt) in packages/provider-acp',
      at: '2026-11-10',
    },
  },
  // Text generators for small calls (D24): experimental, each with a release check that waits on
  // an account, or on the app running on this Mac.
  {
    id: 'openai',
    group: 'text_generator',
    name: 'OpenAI',
    connects: 'An OpenAI API key, in Settings › AI › Small calls',
    status: 'experimental',
    mark: 'OA',
    check: 'openai',
    evidence: {
      status: 'needs_credentials',
      run: 'pnpm release:services --only openai with OPENAI_API_KEY and STRUKT_CHECK_OPENAI_MODEL. No key was lent',
      at: '2026-11-10',
    },
  },
  {
    id: 'openrouter',
    group: 'text_generator',
    name: 'OpenRouter',
    connects: 'An OpenRouter key, in Settings › AI › Small calls',
    status: 'experimental',
    mark: 'OR',
    check: 'openrouter',
    evidence: {
      status: 'needs_credentials',
      run: 'pnpm release:services --only openrouter with OPENROUTER_API_KEY and STRUKT_CHECK_OPENROUTER_MODEL. No key was lent',
      at: '2026-11-10',
    },
  },
  {
    id: 'ollama',
    group: 'text_generator',
    name: 'Ollama',
    connects: 'Ollama running on this Mac. No key',
    status: 'experimental',
    mark: 'Ol',
    check: 'ollama',
    evidence: {
      status: 'not_tested',
      run: 'pnpm release:services --only ollama with Ollama running. Ollama isn’t installed on the build Mac yet',
      at: '2026-11-10',
    },
  },
  {
    id: 'lm-studio',
    group: 'text_generator',
    name: 'LM Studio',
    connects: 'LM Studio’s server running on this Mac. No key',
    status: 'experimental',
    mark: 'LM',
    check: 'lm-studio',
    evidence: {
      status: 'not_tested',
      run: 'pnpm release:services --only lm-studio with LM Studio’s server on. LM Studio isn’t installed on the build Mac yet',
      at: '2026-11-10',
    },
  },
  {
    id: 'openai-compatible',
    group: 'text_generator',
    name: 'Other endpoints',
    via: 'that speak chat completions',
    connects: 'Its address, and a key when it needs one',
    status: 'experimental',
    mark: 'AI',
    check: 'openai-compatible',
    evidence: {
      status: 'needs_credentials',
      run: 'pnpm release:services --only openai-compatible with STRUKT_CHECK_OPENAI_COMPATIBLE_URL. No endpoint was lent',
      at: '2026-11-10',
    },
  },
  {
    id: 'github',
    group: 'code_host',
    name: 'GitHub',
    connects: 'Your GitHub CLI login, or a token',
    status: 'tested',
    mark: 'GH',
    provider: 'provider-github',
    check: 'github',
    evidence: {
      status: 'verified_real',
      run: 'pnpm release:services --only github, write run on a check repo with STRUKT_CHECK_GITHUB_PR: every step passed',
      at: '2026-11-09',
    },
  },
  {
    id: 'github-enterprise',
    group: 'code_host',
    name: 'GitHub Enterprise',
    connects: 'A token',
    status: 'works',
    mark: 'GH',
  },
  // An experimental code host (ADR 0034): off by default, never Ready until a release check passes.
  {
    id: 'gitlab',
    group: 'code_host',
    name: 'GitLab',
    connects: 'A personal access token, on gitlab.com or your own server',
    status: 'experimental',
    mark: 'GL',
    evidence: {
      status: 'verified_mocks',
      run: 'the code host contract and mapping tests against a fake GitLab API in packages/provider-gitlab',
      at: '2026-12-02',
    },
  },
  { id: 'bitbucket', group: 'code_host', name: 'Bitbucket', connects: '', status: 'unsupported', mark: 'Bb' },
  {
    id: 'linear',
    group: 'tracker',
    name: 'Linear',
    connects: 'An API key, or Sign in with your own OAuth app',
    status: 'works',
    mark: 'Li',
    check: 'linear',
    evidence: {
      status: 'needs_credentials',
      run: 'pnpm release:services --only linear with LINEAR_API_KEY and STRUKT_CHECK_LINEAR_ISSUE. No key yet',
      at: '2026-11-09',
    },
  },
  {
    id: 'linear-mcp',
    group: 'tracker',
    name: 'Linear',
    via: 'through Linear’s MCP server',
    connects: 'Sign in through Linear’s MCP. Strukt maps it as it connects',
    // The one MCP route that can be Ready: the owner's route (owner's answer, 9 November 2026).
    // Its contract runs in provider-mcp's tests, and its release check runs it inside the engine.
    status: 'tested',
    mark: 'Li',
    provider: 'provider-mcp',
    check: 'linear-mcp',
    evidence: {
      status: 'verified_real',
      run: 'pnpm release:services --only linear-mcp with STRUKT_CHECK_LINEAR_MCP_ISSUE on the owner’s app (default data folder, engine from source): Connect, Read data (6 reads) and Change an issue and put it back (the tracker contract, 11 of 11, 4 changes put back) passed against the real server',
      at: '2026-11-09',
    },
  },
  {
    id: 'jira',
    group: 'tracker',
    name: 'Jira',
    via: 'through MCP',
    connects: 'Its MCP server, mapped as a tracker',
    status: 'works',
    mark: 'Ji',
  },
  {
    id: 'mcp-tracker',
    group: 'tracker',
    name: 'Other trackers',
    via: 'through MCP',
    connects: 'Their MCP server, mapped as a tracker',
    status: 'works',
    mark: 'M',
  },
];

/**
 * Services kept out of the user guide's table, as well as the website (which lists only Ready
 * ones). The owner's call: Jira has no test site, so Strukt doesn't show it (decision 11). A Jira
 * MCP server still connects, maps as a tracker and says Strukt hasn't tested it (mcpServices.ts).
 */
export const UNLISTED_SERVICE_IDS: readonly string[] = ['jira'];

/**
 * An experimental entry that claims Ready: a contract suite of its own (`provider`) or a real run
 * that passed. Passing its release check against the real service is what promotes it, so an
 * experimental entry with either is out of date. tooling/test/services.test.ts fails on one.
 */
export const claimsReady = (s: ServiceEntry): boolean =>
  s.status === 'experimental' && (Boolean(s.provider) || s.evidence?.status === 'verified_real');

/** Experimental entries that ship: the ones the website's Experimental note and the app may name. */
export const shippedExperimental = (list: readonly ServiceEntry[] = SERVICES): ServiceEntry[] =>
  list.filter((s) => s.status === 'experimental' && !s.planned);

/** The name with how it connects, as one label ("Claude, with an Anthropic API key"). */
export const serviceLabel = (s: ServiceEntry): string => (s.via ? `${s.name}, ${s.via}` : s.name);

/**
 * The services list's entry for a built-in provider in the app, so Settings › Connections shows
 * the same label as the website. Claude has one entry per way of reaching it: `claudeAuth` is the
 * `ai.claudeAuth` setting. Null for a provider the list doesn't name.
 */
export function serviceForProvider(providerId: string, claudeAuth?: string | null): ServiceEntry | null {
  const id =
    providerId === 'claude' ? (claudeAuth === 'claude_cli' ? 'claude-cli' : 'claude-api-key') : providerId;
  return SERVICES.find((s) => s.id === id) ?? null;
}
