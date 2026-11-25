/**
 * Services Strukt recognizes when you connect their MCP server, and whether Strukt has tested
 * them. A recognized server still gets its profile from its own tools (provider-mcp's
 * `profileOf`). This only names the service: its card then says who publishes the server
 * (mcpOfficial.ts) and, for a service Strukt tested, "Tested with Strukt". Others get no note.
 * Tested comes from the services list (services.ts), never from here.
 */
import { SERVICES } from './services';

interface McpServiceRule {
  /** The service as people know it. */
  name: string;
  /** Matches the server's name, id, address or command, in lowercase. */
  match: RegExp;
  /** Its entry in the services list when it has one ("jira"). */
  serviceId?: string;
}

// Most specific first: Atlassian's servers name Bitbucket, Jira and Confluence together.
const RULES: readonly McpServiceRule[] = [
  { name: 'Bitbucket', match: /\bbitbucket\b/ },
  { name: 'Jira', match: /\bjira\b/, serviceId: 'jira' },
  { name: 'Confluence', match: /\bconfluence\b/ },
  { name: 'Linear', match: /\blinear\b/, serviceId: 'linear-mcp' },
  { name: 'GitHub', match: /\bgithub\b/ },
  { name: 'GitLab', match: /\bgitlab\b/ },
  { name: 'Notion', match: /\bnotion(hq)?\b/ },
  { name: 'Slack', match: /\bslack\b/ },
  { name: 'Resend', match: /\bresend\b/ },
  { name: 'PostgreSQL', match: /\bpostgres(ql)?\b/ },
  { name: 'Sentry', match: /\bsentry\b/ },
  { name: 'Better Stack', match: /\bbetter[\s_-]?stack\b|\blogtail\b/ },
  { name: 'Stripe', match: /\bstripe\b/ },
  { name: 'Supabase', match: /\bsupabase\b/ },
  { name: 'Neon', match: /\bneon\b/ },
  { name: 'PostHog', match: /\bposthog\b/ },
  { name: 'Figma', match: /\bfigma\b/ },
  { name: 'Sanity', match: /\bsanity\b/ },
  { name: 'Contentful', match: /\bcontentful\b/ },
  { name: 'Postmark', match: /\bpostmark\b/ },
];

/** An Atlassian server covers several products: its category says which one it is. */
const ATLASSIAN = /\batlassian\b/;
const ATLASSIAN_BY_CATEGORY: Record<string, string> = {
  tracker: 'Jira',
  code_host: 'Bitbucket',
  docs: 'Confluence',
};

export interface McpServiceMatch {
  /** The service as people know it ("Jira"). */
  name: string;
  /** Strukt has tested this service through MCP (its services list entry is Ready). */
  tested: boolean;
}

/** The mark a server Strukt tested gets. Other servers get none. */
export const MCP_TESTED_LABEL = 'Tested with Strukt';

/** What `mcpServiceOf` reads: everything that names a server. */
export interface McpServiceHints {
  /** Display name, id, registry name, its own title, address or command line. */
  names: readonly (string | null | undefined)[];
  /** The category its profile found, for a server that covers several products. */
  category?: string | null;
}

const ruleFor = (name: string) => RULES.find((r) => r.name === name);

/**
 * The service a connected MCP server is, from its names, address and command. Null when Strukt
 * doesn't recognize it: then it is just an MCP server.
 */
export function mcpServiceOf(hints: McpServiceHints): McpServiceMatch | null {
  const text = hints.names
    .filter((n): n is string => typeof n === 'string' && n.length > 0)
    .join(' ')
    .toLowerCase()
    // A registry name's namespace says where its author publishes ("io.github.someone/…"), not
    // which service it is.
    .replace(/\bio\.github\./g, '');
  if (!text) return null;
  let rule = RULES.find((r) => r.match.test(text));
  if (!rule && ATLASSIAN.test(text)) {
    const name = ATLASSIAN_BY_CATEGORY[hints.category ?? ''];
    rule = name ? ruleFor(name) : { name: 'Atlassian', match: ATLASSIAN };
  }
  if (!rule) return null;
  const entry = rule.serviceId ? SERVICES.find((s) => s.id === rule.serviceId) : undefined;
  return { name: rule.name, tested: entry?.status === 'tested' };
}
