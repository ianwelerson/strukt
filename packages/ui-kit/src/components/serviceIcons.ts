/**
 * Which logo a service gets: built-in providers, agents and MCP servers are matched by their id,
 * name, command or URL against the brand marks of simple-icons (CC0). Only the icons listed here
 * are imported, so the bundle carries these and not the whole set.
 */
import {
  siAirtable,
  siAlgolia,
  siAnthropic,
  siAsana,
  siAtlassian,
  siAuth0,
  siBetterstack,
  siBitbucket,
  siBrave,
  siBuildkite,
  siBun,
  siCircleci,
  siClaude,
  siClerk,
  siClickhouse,
  siClickup,
  siCloudflare,
  siCodeberg,
  siConfluence,
  siContentful,
  siConvex,
  siCursor,
  siCypress,
  siDatabricks,
  siDatadog,
  siDatocms,
  siDeno,
  siDigitalocean,
  siDirectus,
  siDiscord,
  siDocker,
  siDropbox,
  siElasticsearch,
  siExcalidraw,
  siFigma,
  siFirebase,
  siGhost,
  siGitea,
  siGithub,
  siGithubcopilot,
  siGitlab,
  siGmail,
  siGooglebigquery,
  siGooglecalendar,
  siGooglecloud,
  siGoogledrive,
  siGooglegemini,
  siGooglemaps,
  siGrafana,
  siHubspot,
  siHuggingface,
  siIntercom,
  siJetbrains,
  siJira,
  siKubernetes,
  siLinear,
  siLmstudio,
  siMailchimp,
  siMailgun,
  siMiro,
  siMistralai,
  siMongodb,
  siMysql,
  siN8n,
  siNeon,
  siNetlify,
  siNewrelic,
  siNodedotjs,
  siNotion,
  siNpm,
  siObsidian,
  siOkta,
  siOllama,
  siOpenrouter,
  siPagerduty,
  siPayloadcms,
  siPaypal,
  siPerplexity,
  siPlanetscale,
  siPostgresql,
  siPosthog,
  siPrisma,
  siPrismic,
  siPuppeteer,
  siRailway,
  siRaycast,
  siRedis,
  siRender,
  siReplicate,
  siResend,
  siSanity,
  siSentry,
  siShopify,
  siShortcut,
  siSnowflake,
  siSnyk,
  siSqlite,
  siStoryblok,
  siStorybook,
  siStrapi,
  siStripe,
  siSupabase,
  siTerraform,
  siTodoist,
  siTrello,
  siTurso,
  siUpstash,
  siVercel,
  siWebflow,
  siWordpress,
  siYoutube,
  siZapier,
  siZedindustries,
  siZendesk,
} from 'simple-icons';
import { contrast } from '../theme/color';

export interface ServiceIcon {
  /** simple-icons' slug: `resend`, `claude`. */
  slug: string;
  /** The brand's name: "Resend". */
  title: string;
  /** One SVG path in a 24 by 24 box. */
  path: string;
  /** The brand color, `#rrggbb`. */
  hex: string;
  /** The brand color where it reads on the dark theme's logo tile, else null (use the foreground). */
  onDark: string | null;
  /** The same on the light theme's tile. */
  onLight: string | null;
}

interface IconSource {
  slug: string;
  title: string;
  path: string;
  hex: string;
}

/** The logo tile is `--raised-2`; these are its default dark and light values. */
const TILE_DARK = '#23272e';
const TILE_LIGHT = '#ececec';
/** WCAG's minimum for graphics (1.4.11): below it the mark is drawn in the theme's foreground. */
const MIN_CONTRAST = 3;

/** Package runners and platforms: matched only when nothing more specific names the service. */
const GENERIC = new Set(['docker', 'npm', 'nodedotjs', 'deno', 'bun']);

/** Each icon with the words that name it, besides its slug. */
const ICONS: [IconSource, ...string[]][] = [
  [siClaude, 'claudecode', 'claudeai'],
  [siAnthropic],
  [siGithub, 'githubcopilot', 'gh'],
  [siGitlab],
  [siBitbucket],
  [siGitea],
  [siCodeberg],
  [siLinear, 'linearapp'],
  [siJira],
  [siAtlassian],
  [siConfluence],
  [siResend],
  [siVercel],
  [siSentry],
  [siStripe],
  [siFigma],
  [siNotion, 'notionhq'],
  [siSupabase],
  [siBetterstack, 'logtail', 'betteruptime'],
  [siPostgresql, 'postgres', 'postgresql', 'pg'],
  [siMysql],
  [siSqlite],
  [siMongodb, 'mongo'],
  [siRedis],
  [siCloudflare],
  [siNetlify],
  [siDocker],
  [siGoogledrive, 'gdrive'],
  [siGmail],
  [siGooglecalendar, 'gcal'],
  [siGooglecloud, 'gcp'],
  [siGooglebigquery, 'bigquery'],
  [siGooglemaps],
  [siGooglegemini, 'gemini'],
  [siDiscord],
  [siPuppeteer],
  [siNpm],
  [siNodedotjs, 'node', 'nodejs'],
  [siDeno],
  [siBun],
  [siDatadog],
  [siGrafana],
  [siPosthog],
  [siContentful],
  [siSanity],
  [siStrapi],
  [siStoryblok],
  [siPrismic],
  [siDirectus],
  [siGhost],
  [siDatocms],
  [siPayloadcms, 'payload'],
  [siWordpress],
  [siWebflow],
  [siAsana],
  [siTrello],
  [siClickup],
  [siTodoist],
  [siShortcut],
  [siPrisma],
  [siNeon, 'neondatabase'],
  [siFirebase],
  [siHubspot],
  [siZendesk],
  [siIntercom],
  [siShopify],
  [siAirtable],
  [siObsidian],
  [siKubernetes, 'k8s', 'kubectl'],
  [siTerraform],
  [siUpstash],
  [siPlanetscale],
  [siTurso],
  [siElasticsearch, 'elastic'],
  [siClickhouse],
  [siSnowflake],
  [siDatabricks],
  [siAlgolia],
  [siStorybook],
  [siPagerduty],
  [siNewrelic],
  [siZapier],
  [siN8n],
  [siHuggingface, 'hf'],
  [siBrave],
  [siPerplexity],
  [siMailgun],
  [siMailchimp],
  [siMistralai, 'mistral'],
  [siOllama],
  // Agents and model hosts that experimental integrations and local ACP agents name.
  [siOpenrouter],
  [siLmstudio, 'lmstudio'],
  [siGithubcopilot, 'copilot'],
  [siCursor],
  [siZedindustries, 'zed'],
  [siJetbrains, 'junie'],
  [siReplicate],
  [siDropbox],
  [siYoutube],
  [siMiro],
  [siRailway],
  [siRender],
  [siDigitalocean],
  [siCircleci],
  [siBuildkite],
  [siSnyk],
  [siPaypal],
  [siAuth0],
  [siClerk],
  [siOkta],
  [siConvex],
  [siCypress],
  [siExcalidraw],
  [siRaycast],
];

const colorOn = (hex: string, tile: string) => (contrast(hex, tile) >= MIN_CONTRAST ? hex : null);

const BY_WORD = new Map<string, ServiceIcon>();
for (const [icon, ...words] of ICONS) {
  const hex = `#${icon.hex.toLowerCase()}`;
  const entry: ServiceIcon = {
    slug: icon.slug,
    title: icon.title,
    path: icon.path,
    hex,
    onDark: colorOn(hex, TILE_DARK),
    onLight: colorOn(hex, TILE_LIGHT),
  };
  for (const w of [icon.slug, icon.title.toLowerCase().replace(/[^a-z0-9]/g, ''), ...words])
    if (!BY_WORD.has(w)) BY_WORD.set(w, entry);
}

/**
 * A registry name's namespace says where its author publishes (`io.github.someone/…`,
 * `com.example/…`), not which service it is, so only the part after it counts.
 */
const REGISTRY_NAMESPACE = /^[a-z0-9-]+(\.[a-z0-9-]+)+\//;

/** The words of a hint: `@sentry/mcp-server` → sentry, mcp, server; pairs joined for "Better Stack". */
function wordsOf(hint: string): string[] {
  const parts = hint
    .toLowerCase()
    .replace(REGISTRY_NAMESPACE, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const pairs = parts.slice(1).map((p, i) => parts[i] + p);
  return [...parts, ...pairs];
}

/** The best icon one hint names: a specific service before a generic runner. */
function iconIn(hint: string): { icon: ServiceIcon; generic: boolean } | undefined {
  let generic: ServiceIcon | undefined;
  for (const w of wordsOf(hint)) {
    const icon = BY_WORD.get(w);
    if (!icon) continue;
    if (!GENERIC.has(icon.slug)) return { icon, generic: false };
    generic ??= icon;
  }
  return generic ? { icon: generic, generic: true } : undefined;
}

/**
 * The logo for a service from what is known about it, most telling first: a provider id
 * (`linear`, `mcp-jira`), a display name ("Better Stack"), an MCP server's command
 * (`npx -y resend-mcp`) or URL (`https://mcp.sentry.dev/mcp`). Undefined when none is known.
 */
export function serviceIconFor(...hints: readonly (string | null | undefined)[]): ServiceIcon | undefined {
  let generic: ServiceIcon | undefined;
  for (const hint of hints) {
    if (!hint) continue;
    const found = iconIn(hint);
    if (!found) continue;
    if (!found.generic) return found.icon;
    generic ??= found.icon;
  }
  return generic;
}

/** Up to two initials for the letter mark: "Tracker (demo)" → "T", "Better Stack" → "BS". */
export function initialsOf(name: string, max = 2): string {
  const words = name
    .replace(/\(.*?\)/g, ' ')
    .split(/[\s_-]+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean);
  const letters = words.map((w) => w[0]!.toUpperCase()).join('');
  return (letters || name.trim().slice(0, 1).toUpperCase() || '?').slice(0, max);
}
