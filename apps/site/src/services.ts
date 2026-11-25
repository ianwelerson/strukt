/**
 * The services the website lists: only the Ready ones, from the same list as the user guide
 * (packages/shared/src/services.ts). A service that isn't Ready never shows here or in the
 * site's copy, except an experimental one that ships, in its own note under the grid.
 * tooling/test/services.test.ts checks both.
 */
import { SERVICE_GROUPS, SERVICES, shippedExperimental, type ServiceEntry } from '@strukt/shared/services';
import * as icons from 'simple-icons';

export const siteServices: readonly ServiceEntry[] = SERVICES.filter((s) => s.status === 'tested');

/**
 * Integrations marked experimental that ship (ADR 0034), for the small note under the grid. Planned
 * ones stay out until they are built.
 */
export const siteExperimental: readonly ServiceEntry[] = shippedExperimental(SERVICES);

/** The note's words. */
export const EXPERIMENTAL_NOTE = 'Early integrations you can turn on in Settings. Not checked on release.';

/** The groups with at least one Ready service, in order. */
export const siteGroups = SERVICE_GROUPS.map((g) => ({
  ...g,
  services: siteServices.filter((s) => s.group === g.id),
})).filter((g) => g.services.length > 0);

/** The Ready names joined for a sentence. */
const names = [...new Set(siteServices.map((s) => s.name))];
export const readyNames =
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');

/** The line under the services title: the tested names first, then any other MCP server. */
export const MCP_LINE = `${readyNames} are tested against the real service. Connect any other MCP server and Strukt reads what it offers and brings it into Work, chats and dashboards where it can.`;

/** Each service's logo, by service id to a simple-icons slug. A service without one shows its mark. */
const LOGO_SLUGS: Record<string, string> = {
  'claude-api-key': 'claude',
  'claude-cli': 'claude',
  github: 'github',
  linear: 'linear',
  'linear-mcp': 'linear',
};

const bySlug = new Map(
  Object.values(icons)
    .filter((i): i is icons.SimpleIcon => typeof i === 'object' && i !== null && 'slug' in i)
    .map((i) => [i.slug, i]),
);

export const logoOf = (id: string): { path: string; title: string } | undefined => {
  const icon = bySlug.get(LOGO_SLUGS[id] ?? '');
  return icon ? { path: icon.path, title: icon.title } : undefined;
};
