/**
 * Who publishes an MCP server, and whether it is the service's own (ADR 0040). Strukt always
 * recommends a service's official server first and says plainly when one runs through someone
 * else ("Runs through mcp-dir on GitHub, not Neon").
 *
 * A server is tied to a known service only by strong signals: its registry namespace verified on
 * the service's domains or GitHub orgs, an address on its domains, a repo in its orgs, or a
 * package of the service's (its own, or one in its npm scope). Never by a word in its name: a
 * "Neon CRM" server just names its publisher. Then three checks, cheapest first:
 * 1. The list below: official servers of common services, each checked against the vendor's own
 *    docs or repo (`source`) on the day in `checked`.
 * 2. Registry ownership: the MCP Registry verifies a name's namespace (`com.resend/…` needs
 *    resend.com, `io.github.resend/…` the resend account on GitHub), so a namespace on the
 *    service's domain or GitHub org is the service's own.
 * 3. With your consent, a small AI call that reads the service's own docs (provider-mcp's
 *    `lookupOfficial`), checked before it is shown. Its finds are passed in as `lookups`.
 *
 * Browser-safe: the app labels servers with the same rules the engine ranks them by.
 */

export interface OfficialRemote {
  url: string;
  /** How you sign in: in the browser, or with a key sent as a header. */
  signIn: 'oauth' | 'oauth-or-key' | 'key';
  /** The header a key goes in, when it takes one ("Authorization", "Bearer "). */
  header?: { name: string; prefix?: string };
}

export interface OfficialPackage {
  registryType: 'npm' | 'pypi';
  identifier: string;
  /** Variables it needs, kept in the Keychain. */
  secretEnv: string[];
}

export interface OfficialMcpServer {
  /** The service as people know it. Matches mcpServices.ts's names. */
  service: string;
  /** Other words people search for it by ("betterstack"). */
  aliases?: string[];
  /** Its own domains: a server address on one of them is the service's. */
  domains: string[];
  /** Its GitHub organizations: a repo or `io.github.<org>` name under one is the service's. */
  githubOrgs: string[];
  /**
   * Its npm scopes: only the scope's owner can publish under it, so a package in one is the
   * service's. Each was checked on registry.npmjs.org on 2026-11-15 (a package in the scope lists
   * a repo of the service's). PyPI has no scopes: only `package.identifier` counts there.
   */
  packageScopes?: string[];
  remote?: OfficialRemote;
  package?: OfficialPackage;
  /** Its repo, when it has a public one. */
  repository?: string;
  /** The vendor's page (or repo) the entry was checked against. */
  source: string;
  /** When it was checked, YYYY-MM-DD. */
  checked: string;
}

/**
 * Official servers, each checked on the vendor's own page. Remote first: it signs in through the
 * browser and runs nothing on your Mac. Keep entries to what `source` says.
 */
export const OFFICIAL_MCP_SERVERS: readonly OfficialMcpServer[] = [
  {
    service: 'Resend',
    domains: ['resend.com'],
    githubOrgs: ['resend'],
    remote: {
      url: 'https://mcp.resend.com/mcp',
      signIn: 'oauth-or-key',
      header: { name: 'Authorization', prefix: 'Bearer ' },
    },
    package: { registryType: 'npm', identifier: 'resend-mcp', secretEnv: ['RESEND_API_KEY'] },
    repository: 'https://github.com/resend/resend-mcp',
    source: 'https://resend.com/docs/mcp-server',
    checked: '2026-11-10',
  },
  {
    service: 'Better Stack',
    aliases: ['betterstack', 'better-stack', 'logtail'],
    domains: ['betterstack.com'],
    githubOrgs: ['BetterStackHQ'],
    packageScopes: ['@logtail'],
    remote: {
      url: 'https://mcp.betterstack.com',
      signIn: 'oauth-or-key',
      header: { name: 'Authorization', prefix: 'Bearer ' },
    },
    source: 'https://betterstack.com/docs/getting-started/integrations/mcp/',
    checked: '2026-11-10',
  },
  {
    service: 'Sentry',
    domains: ['sentry.io', 'sentry.dev'],
    githubOrgs: ['getsentry'],
    packageScopes: ['@sentry'],
    remote: { url: 'https://mcp.sentry.dev/mcp', signIn: 'oauth' },
    source: 'https://mcp.sentry.dev/',
    checked: '2026-11-10',
  },
  {
    service: 'Notion',
    domains: ['notion.com', 'notion.so'],
    githubOrgs: ['makenotion'],
    packageScopes: ['@notionhq'],
    remote: { url: 'https://mcp.notion.com/mcp', signIn: 'oauth' },
    source: 'https://developers.notion.com/guides/mcp/get-started-with-mcp',
    checked: '2026-11-10',
  },
  {
    service: 'Linear',
    domains: ['linear.app'],
    githubOrgs: ['linear'],
    packageScopes: ['@linear'],
    remote: {
      url: 'https://mcp.linear.app/mcp',
      signIn: 'oauth-or-key',
      header: { name: 'Authorization', prefix: 'Bearer ' },
    },
    source: 'https://linear.app/docs/mcp',
    checked: '2026-11-10',
  },
  {
    service: 'GitHub',
    domains: ['github.com', 'githubcopilot.com'],
    githubOrgs: ['github'],
    remote: {
      url: 'https://api.githubcopilot.com/mcp/',
      signIn: 'oauth-or-key',
      header: { name: 'Authorization', prefix: 'Bearer ' },
    },
    repository: 'https://github.com/github/github-mcp-server',
    source: 'https://github.com/github/github-mcp-server',
    checked: '2026-11-10',
  },
  {
    service: 'GitLab',
    domains: ['gitlab.com'],
    githubOrgs: ['gitlabhq'],
    packageScopes: ['@gitlab'],
    remote: { url: 'https://gitlab.com/api/v4/mcp', signIn: 'oauth' },
    source: 'https://docs.gitlab.com/user/gitlab_duo/model_context_protocol/mcp_server/',
    checked: '2026-11-10',
  },
  // Atlassian's one server covers Jira, Confluence and Bitbucket.
  ...(['Jira', 'Confluence', 'Bitbucket', 'Atlassian'] as const).map((service): OfficialMcpServer => ({
    service,
    domains: ['atlassian.com'],
    githubOrgs: ['atlassian'],
    packageScopes: ['@atlaskit'],
    remote: { url: 'https://mcp.atlassian.com/v2/mcp', signIn: 'oauth' },
    source:
      'https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/',
    checked: '2026-11-10',
  })),
  {
    service: 'Slack',
    domains: ['slack.com', 'slack.dev'],
    githubOrgs: ['slackapi'],
    packageScopes: ['@slack'],
    remote: { url: 'https://mcp.slack.com/mcp', signIn: 'oauth' },
    source: 'https://docs.slack.dev/ai/mcp-server/',
    checked: '2026-11-10',
  },
  {
    service: 'Stripe',
    domains: ['stripe.com'],
    githubOrgs: ['stripe'],
    packageScopes: ['@stripe'],
    remote: {
      url: 'https://mcp.stripe.com',
      signIn: 'oauth-or-key',
      header: { name: 'Authorization', prefix: 'Bearer ' },
    },
    source: 'https://docs.stripe.com/mcp',
    checked: '2026-11-10',
  },
  {
    service: 'Supabase',
    domains: ['supabase.com'],
    githubOrgs: ['supabase'],
    packageScopes: ['@supabase'],
    remote: { url: 'https://mcp.supabase.com/mcp', signIn: 'oauth' },
    repository: 'https://github.com/supabase/mcp',
    source: 'https://supabase.com/docs/guides/getting-started/mcp',
    checked: '2026-11-10',
  },
  {
    // Neon moved from neon.tech to neon.com: its registry name is com.neon, its server still
    // runs on mcp.neon.tech.
    service: 'Neon',
    domains: ['neon.com', 'neon.tech'],
    githubOrgs: ['neondatabase'],
    packageScopes: ['@neondatabase'],
    remote: {
      url: 'https://mcp.neon.tech/mcp',
      signIn: 'oauth-or-key',
      header: { name: 'Authorization', prefix: 'Bearer ' },
    },
    repository: 'https://github.com/neondatabase/mcp-server-neon',
    source: 'https://neon.com/docs/ai/neon-mcp-server',
    checked: '2026-11-14',
  },
  {
    service: 'PostHog',
    domains: ['posthog.com'],
    githubOrgs: ['PostHog'],
    packageScopes: ['@posthog'],
    remote: { url: 'https://mcp.posthog.com/mcp', signIn: 'oauth' },
    source: 'https://posthog.com/docs/model-context-protocol',
    checked: '2026-11-10',
  },
  {
    service: 'Figma',
    domains: ['figma.com'],
    githubOrgs: ['figma'],
    packageScopes: ['@figma'],
    remote: { url: 'https://mcp.figma.com/mcp', signIn: 'oauth' },
    source: 'https://developers.figma.com/docs/figma-mcp-server/',
    checked: '2026-11-10',
  },
  {
    service: 'Sanity',
    domains: ['sanity.io'],
    githubOrgs: ['sanity-io'],
    packageScopes: ['@sanity'],
    remote: {
      url: 'https://mcp.sanity.io',
      signIn: 'oauth-or-key',
      header: { name: 'Authorization', prefix: 'Bearer ' },
    },
    source: 'https://www.sanity.io/docs/ai/mcp-server',
    checked: '2026-11-10',
  },
  {
    service: 'Contentful',
    domains: ['contentful.com'],
    githubOrgs: ['contentful'],
    packageScopes: ['@contentful'],
    package: {
      registryType: 'npm',
      identifier: '@contentful/mcp-server',
      secretEnv: ['CONTENTFUL_MANAGEMENT_ACCESS_TOKEN'],
    },
    repository: 'https://github.com/contentful/contentful-mcp-server',
    source: 'https://github.com/contentful/contentful-mcp-server',
    checked: '2026-11-10',
  },
  {
    service: 'Postmark',
    domains: ['postmarkapp.com', 'activecampaign.com'],
    githubOrgs: ['ActiveCampaign'],
    packageScopes: ['@activecampaign'],
    package: {
      registryType: 'npm',
      identifier: '@activecampaign/postmark-mcp',
      secretEnv: ['POSTMARK_SERVER_TOKEN'],
    },
    repository: 'https://github.com/ActiveCampaign/postmark-mcp',
    source: 'https://github.com/ActiveCampaign/postmark-mcp',
    checked: '2026-11-10',
  },
];

/**
 * Services that wrap many other services' APIs as MCP servers. Their servers are never the
 * service's own: they are listed last and only used when you pick one.
 */
export const MCP_REQUIREMENTWAYS: readonly { name: string; namespaces: string[]; hosts: string[] }[] = [
  { name: 'Apify', namespaces: ['com.apify'], hosts: ['apify.com'] },
  { name: 'Smithery', namespaces: ['ai.smithery'], hosts: ['smithery.ai'] },
  { name: 'MCP Armory', namespaces: ['com.mcparmory', 'io.github.mcparmory'], hosts: ['mcparmory.com'] },
  { name: 'WayStation', namespaces: ['ai.waystation'], hosts: ['waystation.ai'] },
  { name: 'Pipeworx', namespaces: ['io.github.pipeworx-io'], hosts: ['pipeworx.io'] },
];

/** A server found by the docs lookup, after its checks passed (`lookupOfficial`). */
export interface OfficialLookup {
  service: string;
  domain: string;
  /** The page it was found on, on the service's domain. */
  source: string;
  remote?: OfficialRemote;
  package?: OfficialPackage;
  at: number;
}

/** Who publishes a server, as every place that shows a server says it. */
export interface McpOrigin {
  /** Published by the service itself. */
  official: boolean;
  /** The service it is for, when Strukt can tell ("Resend"). */
  service: string | null;
  /** Who publishes it ("Resend", "MCP Armory", "someone on GitHub"). */
  publisher: string;
  /** A gateway that wraps many services: listed last, used only when you pick it. */
  gateway: boolean;
  /** How Strukt knows: its checked list, the registry's verified name, or a docs lookup. */
  basis: 'known' | 'registry' | 'lookup' | 'none';
}

/** What `mcpOriginOf` reads about a server. Every field is optional. */
export interface McpOriginHints {
  /** The service it is for, when known (a search for "resend", a recognized server). */
  service?: string | null;
  /** Its MCP Registry name (`com.mcparmory/resend`). */
  registryName?: string | null;
  /** Its repo, as the registry lists it. */
  repository?: string | null;
  /** Its remote addresses. */
  urls?: readonly (string | null | undefined)[];
  /** Its packages (`resend-mcp`, `@contentful/mcp-server`, `ghcr.io/mcparmory/resend`). */
  packages?: readonly (string | null | undefined)[];
  /** Its own title, for a service the list doesn't know. */
  title?: string | null;
  /** Servers found by docs lookups. */
  lookups?: readonly OfficialLookup[];
}

/** A name reduced to its letters and digits, for matching services. */
export const serviceSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The list's entry for a service, by its name or another word for it. */
export function officialEntryFor(service: string | null | undefined): OfficialMcpServer | null {
  if (!service) return null;
  const s = serviceSlug(service);
  if (!s) return null;
  return (
    OFFICIAL_MCP_SERVERS.find(
      (e) => serviceSlug(e.service) === s || (e.aliases ?? []).some((a) => serviceSlug(a) === s),
    ) ?? null
  );
}

/** `https://mcp.resend.com/mcp` → `mcp.resend.com`. Null for anything that isn't a URL. */
export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** The host is the domain or one of its subdomains. */
export const onDomain = (host: string | null, domain: string): boolean =>
  Boolean(host) && (host === domain.toLowerCase() || host!.endsWith(`.${domain.toLowerCase()}`));

/** `https://github.com/resend/resend-mcp` → `resend`. */
export function githubOrgOf(url: string | null | undefined): string | null {
  const m = /^(?:git\+)?https?:\/\/(?:www\.)?github\.com\/([^/]+)\//i.exec(url ?? '');
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * Who a registry name's namespace belongs to, as the registry verified it: a domain
 * (`com.resend` → resend.com) or a GitHub account (`io.github.resend` → resend).
 */
export function namespaceOwner(
  registryName: string | null | undefined,
):
  | { kind: 'domain'; domain: string; namespace: string }
  | { kind: 'github'; account: string; namespace: string }
  | null {
  const ns = (registryName ?? '').split('/')[0]?.toLowerCase() ?? '';
  if (!ns || !ns.includes('.')) return null;
  const parts = ns.split('.');
  if (parts[0] === 'io' && parts[1] === 'github' && parts[2])
    return { kind: 'github', account: parts.slice(2).join('.'), namespace: ns };
  return { kind: 'domain', domain: parts.reverse().join('.'), namespace: ns };
}

function gatewayOf(h: McpOriginHints): string | null {
  const ns = namespaceOwner(h.registryName)?.namespace ?? null;
  const hosts = (h.urls ?? []).map(hostOf).filter((x): x is string => Boolean(x));
  const org = githubOrgOf(h.repository);
  for (const g of MCP_REQUIREMENTWAYS) {
    // A remote on the gateway's host runs through it, whoever published the entry.
    if (hosts.some((host) => g.hosts.some((d) => onDomain(host, d)))) return g.name;
  }
  for (const g of MCP_REQUIREMENTWAYS) {
    if (ns && g.namespaces.includes(ns)) return g.name;
    if (org && g.namespaces.some((n) => n === `io.github.${org}`)) return g.name;
    if (
      (h.packages ?? []).some((p) => g.hosts.some((d) => (p ?? '').toLowerCase().includes(d.split('.')[0]!)))
    )
      return g.name;
  }
  return null;
}

/** "MCP Armory", "usefulapi.io", "friendlygeorge on GitHub", or null when nothing says. */
function publisherName(h: McpOriginHints): string | null {
  const gateway = gatewayOf(h);
  if (gateway) return gateway;
  const owner = namespaceOwner(h.registryName);
  if (owner?.kind === 'github') return `${owner.account} on GitHub`;
  if (owner?.kind === 'domain') return owner.domain;
  const org = githubOrgOf(h.repository);
  if (org) return `${org} on GitHub`;
  const host = (h.urls ?? []).map(hostOf).find(Boolean);
  if (host) return host.split('.').slice(-2).join('.');
  return null;
}

/** `resend-mcp@1.2.0` → `resend-mcp`, `@scope/pkg@1` → `@scope/pkg`, `pkg==1.0` → `pkg`. */
export const packageId = (spec: string): string => spec.replace(/(?<=.)@[^/@]*$/, '').replace(/==.*$/, '');

/** What ties a server to a service: its domains, GitHub orgs, npm scopes and package. */
type ServiceSignals = Pick<OfficialMcpServer, 'domains' | 'githubOrgs' | 'packageScopes' | 'package'>;

/** The package is the service's: its own package, or one in an npm scope it owns. */
function servicePackage(e: ServiceSignals, spec: string | null | undefined): boolean {
  if (!spec) return false;
  const id = packageId(spec).toLowerCase();
  if (e.package && id === e.package.identifier.toLowerCase()) return true;
  return (e.packageScopes ?? []).some((scope) => id.startsWith(`${scope.toLowerCase()}/`));
}

/**
 * The server is for this service, by a strong signal only: its registry namespace verified on
 * one of the service's domains or GitHub orgs, an address on one of its domains, a repo in one
 * of its orgs, or the service's package. A word in the server's name never ties it ("Neon CRM"
 * isn't Neon).
 */
function tiedTo(e: ServiceSignals, h: McpOriginHints): boolean {
  const owner = namespaceOwner(h.registryName);
  const orgs = e.githubOrgs.map((o) => o.toLowerCase());
  if (owner?.kind === 'domain' && e.domains.some((d) => onDomain(owner.domain, d))) return true;
  if (owner?.kind === 'github' && orgs.includes(owner.account)) return true;
  if ((h.urls ?? []).some((u) => e.domains.some((d) => onDomain(hostOf(u), d)))) return true;
  const repoOrg = githubOrgOf(h.repository);
  if (repoOrg && orgs.includes(repoOrg)) return true;
  return (h.packages ?? []).some((p) => servicePackage(e, p));
}

/** The service's own server: on its domain, its org, its namespace, or its package. */
function ownedBy(e: ServiceSignals, h: McpOriginHints) {
  const owner = namespaceOwner(h.registryName);
  const orgs = e.githubOrgs.map((o) => o.toLowerCase());
  const nsOk =
    owner?.kind === 'domain'
      ? e.domains.some((d) => onDomain(owner.domain, d))
      : owner?.kind === 'github'
        ? orgs.includes(owner.account)
        : null;
  const urls = (h.urls ?? []).filter((u): u is string => Boolean(u));
  const urlsOk = urls.length ? urls.every((u) => e.domains.some((d) => onDomain(hostOf(u), d))) : null;
  const repoOrg = githubOrgOf(h.repository);
  const pkgOk = (h.packages ?? []).some((p) => servicePackage(e, p));
  // A verified namespace decides, as long as no address it runs points elsewhere.
  if (nsOk !== null) return nsOk && urlsOk !== false;
  if (urlsOk !== null) return urlsOk;
  if (pkgOk) return true;
  return Boolean(repoOrg && orgs.includes(repoOrg) && (h.packages ?? []).length === 0 && urls.length === 0);
}

/** A service a docs lookup found, matched like the list's entries. */
const lookupSignals = (l: OfficialLookup): ServiceSignals => ({
  domains: [l.domain],
  githubOrgs: [],
  ...(l.package ? { package: l.package } : {}),
});

/**
 * The known service a server is for, by strong signals only (`tiedTo`), or null. When several
 * share the signals (Atlassian's one server is Jira's, Confluence's and Bitbucket's), the one
 * the server is named for wins, else its own one, else the first.
 */
function matchService(
  h: McpOriginHints,
): { service: string; signals: ServiceSignals; basis: 'known' | 'lookup' } | null {
  const named = officialEntryFor(h.service)?.service ?? h.service ?? null;
  const known = OFFICIAL_MCP_SERVERS.filter((e) => tiedTo(e, h)).map((e) => ({
    service: e.service,
    signals: e as ServiceSignals,
    basis: 'known' as const,
  }));
  const listed = new Set(OFFICIAL_MCP_SERVERS.map((e) => serviceSlug(e.service)));
  const found = (h.lookups ?? [])
    .filter((l) => !listed.has(serviceSlug(l.service)) && tiedTo(lookupSignals(l), h))
    .map((l) => ({ service: l.service, signals: lookupSignals(l), basis: 'lookup' as const }));
  const all = [...known, ...found];
  return (
    all.find((m) => named && serviceSlug(m.service) === serviceSlug(named)) ??
    all.find((m) => ownedBy(m.signals, h)) ??
    all[0] ??
    null
  );
}

/**
 * Who publishes a server, and whether it is the service's own. A server is tied to a known
 * service only by strong signals (`tiedTo`), never by its name: one that is tied but not from
 * the service runs through someone else, one tied to none just names its publisher. Null when
 * nothing names a publisher (a program you typed in, with no registry name or address).
 */
export function mcpOriginOf(h: McpOriginHints): McpOrigin | null {
  const gateway = gatewayOf(h);
  const match = matchService(h);
  // 1. The checked list, and 3. what a docs lookup found and checked.
  if (match && !gateway && ownedBy(match.signals, h))
    return {
      official: true,
      service: match.service,
      publisher: match.service,
      gateway: false,
      basis: match.basis,
    };
  // 2. The registry's verified namespace, for a service the list doesn't know: the namespace's
  // name is the server's ("com.acme/…" or "io.github.acme/…" for Acme) and its addresses are on
  // the namespace's domain.
  const owner = namespaceOwner(h.registryName);
  if (!match && !gateway && owner) {
    const label = owner.kind === 'github' ? owner.account : owner.domain.split('.').slice(-2)[0]!;
    const service = h.service ?? null;
    const named = [service, h.title].filter((x): x is string => Boolean(x)).map(serviceSlug);
    const hosts = (h.urls ?? []).map(hostOf).filter((x): x is string => Boolean(x));
    const urlsOk =
      owner.kind === 'domain' ? hosts.every((host) => onDomain(host, owner.domain)) : hosts.length === 0;
    // A listed service's name only counts on the list's own terms ("io.github.neon" isn't Neon).
    if (named.includes(serviceSlug(label)) && urlsOk && !officialEntryFor(label)) {
      const name = [service, h.title].find((x) => x && serviceSlug(x) === serviceSlug(label)) ?? label;
      return { official: true, service: name, publisher: name, gateway: false, basis: 'registry' };
    }
  }
  const publisher = publisherName(h);
  if (!publisher) return null;
  return {
    official: false,
    service: match?.service ?? null,
    publisher,
    gateway: Boolean(gateway),
    basis: owner ? 'registry' : 'none',
  };
}

/**
 * What a server's label says: "Official", "Runs through MCP Armory, not Resend" for a server
 * tied to a service it isn't from, or "Published by usefulapi.io" for one tied to no known
 * service.
 */
export function mcpOriginText(o: McpOrigin): string {
  if (o.official) return 'Official';
  if (o.service && o.publisher !== o.service) return `Runs through ${o.publisher}, not ${o.service}`;
  return `Published by ${o.publisher}`;
}

/** The parts of the publisher note, so the app can link the repository it ends with. */
export interface McpPublisherNote {
  /** Who publishes it, as a sentence. */
  who: string;
  /** What to do next, before the repository when there is one. */
  next: string | null;
  /** The repository, when it lists one on https. */
  repository: string | null;
}

/** `https://github.com/neondatabase/mcp-server-neon` → `github.com/neondatabase/mcp-server-neon`. */
export const shortRepoUrl = (url: string): string =>
  url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

/**
 * Who publishes a server you are about to connect, the same in the app and the CLI: "Published
 * by Neon itself.", "Runs through mcp-dir on GitHub, not Neon." or "Published by usefulapi.io.",
 * then a nudge to read its repository, or a note that it lists none.
 */
export function mcpPublisherNote(
  origin: McpOrigin | null | undefined,
  repository?: string | null,
): McpPublisherNote {
  const repo = repository && /^https:\/\//.test(repository) ? repository : null;
  if (origin?.official)
    return {
      who: `Published by ${origin.service ?? origin.publisher} itself.`,
      next: repo ? 'Source:' : null,
      repository: repo,
    };
  const who = origin ? `${mcpOriginText(origin)}.` : 'Strukt can’t tell who publishes it.';
  return repo
    ? { who, next: 'Check its repository before you connect:', repository: repo }
    : {
        who,
        next: 'It lists no repository, so check who publishes it before you connect.',
        repository: null,
      };
}

/** The publisher note as one line of text, for the CLI. */
export function mcpPublisherLine(origin: McpOrigin | null | undefined, repository?: string | null): string {
  const n = mcpPublisherNote(origin, repository);
  return [n.who, n.next, n.repository ? shortRepoUrl(n.repository) : null].filter(Boolean).join(' ');
}

/** Official first, then other publishers, gateways last. Stable within each group. */
export function originRank(o: McpOrigin | null): number {
  if (!o) return 1;
  if (o.official) return 0;
  return o.gateway ? 2 : 1;
}

/** What `serverOriginOf` reads: a connected server as its card shows it. */
export interface ServerOriginHints {
  displayName: string;
  id: string;
  registryName: string | null;
  transport: string;
  /** The command line, or the address. */
  command: string;
  category?: string | null;
  /** Its repository, when the registry lists one. */
  repository?: string | null;
}

/**
 * Who publishes a connected server: the service it is for (from its names), then its registry
 * name, address and the packages its command runs. Null for an API source and for a program
 * nothing names a publisher of.
 */
export function serverOriginOf(
  s: ServerOriginHints,
  service: string | null,
  lookups: readonly OfficialLookup[] = [],
): McpOrigin | null {
  if (s.transport === 'api') return null;
  const words = s.transport === 'stdio' ? s.command.split(/\s+/).filter(Boolean) : [];
  const urls = s.transport === 'stdio' ? words.filter((w) => /^https:\/\//.test(w)) : [s.command];
  // The program itself (npx, uvx, docker) and its flags aren't packages.
  const packages = words.slice(1).filter((w) => !/^(https?:|-)/.test(w));
  return mcpOriginOf({
    service,
    registryName: s.registryName,
    urls,
    packages,
    lookups,
    repository: s.repository ?? null,
  });
}
