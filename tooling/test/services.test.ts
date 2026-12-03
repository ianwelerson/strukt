/**
 * The services list (packages/shared/src/services.ts) is the one source for the user guide's
 * services page, the website's compatibility section and the release checks. These tests fail
 * when one of them stops reading it, or when a Tested service lacks what makes it Tested.
 * (docs.test.ts checks that docs/user/services.md is up to date.)
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NOTES_HEADING, releaseNotes as checksNotes } from '../../packages/service-checks/src/notes';
// @ts-expect-error: a plain ESM script with no types.
import {
  notCheckedSection,
  SERVICES_HEADING,
  servicesSection,
  servicesWarning,
} from '../scripts/release-notes.mjs';
import {
  claimsReady,
  SERVICE_CHECK_IDS,
  SERVICE_STATUS_LABELS,
  SERVICES,
  serviceForProvider,
  shippedExperimental,
  UNLISTED_SERVICE_IDS,
  type ServiceEntry,
} from '../../packages/shared/src/services';
import { mcpServiceOf } from '../../packages/shared/src/mcpServices';
import { FEATURES } from '../../packages/shared/src/features';
import { ROOT } from '../docs/generate';

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

/**
 * The one MCP route that may be Ready: Linear through its MCP server, the route the owner uses
 * (owner's answer of 9 November 2026). It follows the same rule as every Ready service. Any other
 * MCP route stays below Ready.
 */
const MCP_READY = 'linear-mcp';
const isMcpRoute = (s: ServiceEntry) =>
  /\bMCP\b/.test(`${s.via ?? ''} ${s.connects}`) || s.id.startsWith('mcp');

describe('the services list', () => {
  it('has unique ids', () => {
    expect(new Set(SERVICES.map((s) => s.id)).size).toBe(SERVICES.length);
  });

  it('gives every Ready service a provider and a release check, and a provider to no one else', () => {
    for (const s of SERVICES) {
      if (s.status === 'tested') {
        expect(s.provider, s.id).toBeTruthy();
        expect(s.check, s.id).toBeTruthy();
      } else {
        expect(s.provider, s.id).toBeUndefined();
        // A check may exist before it has passed for real; only unsupported services have none.
        if (s.status === 'unsupported') expect(s.check, s.id).toBeUndefined();
      }
    }
    const checks = SERVICES.flatMap((s) => (s.check ? [s.check] : []));
    expect([...checks].sort()).toEqual([...SERVICE_CHECK_IDS].sort());
  });

  it('never lets an experimental entry claim Ready', () => {
    const experimental = SERVICES.filter((s) => s.status === 'experimental');
    // Codex and agents through the Agent Client Protocol are planned (ADR 0034).
    expect(experimental.map((s) => s.id)).toEqual(expect.arrayContaining(['codex', 'acp-agents']));
    for (const s of experimental) {
      expect(claimsReady(s), s.id).toBe(false);
      expect(SERVICE_STATUS_LABELS[s.status]).toBe('Experimental');
    }
    // The rule itself: a contract suite of its own, or a real run that passed, is a Ready claim.
    const entry: ServiceEntry = {
      id: 'x',
      group: 'agent',
      name: 'X',
      connects: '',
      status: 'experimental',
      mark: 'X',
    };
    expect(claimsReady(entry)).toBe(false);
    expect(claimsReady({ ...entry, check: 'claude' })).toBe(false);
    expect(claimsReady({ ...entry, provider: 'provider-x' })).toBe(true);
    expect(claimsReady({ ...entry, evidence: { status: 'verified_real', run: 'r', at: '2026-11-09' } })).toBe(
      true,
    );
    // Only an experimental entry can be planned, and a planned one ships nowhere.
    for (const s of SERVICES.filter((e) => e.planned)) expect(s.status, s.id).toBe('experimental');
    expect(shippedExperimental().every((s) => !s.planned)).toBe(true);
  });

  it.each(SERVICES.filter((s) => s.provider).map((s) => [s.id, s.provider!]))(
    '%s: %s runs a contract suite in its tests',
    (_id, provider) => {
      const dir = `packages/${provider}/test`;
      expect(existsSync(join(ROOT, dir)), dir).toBe(true);
      const text = readdirSync(join(ROOT, dir))
        .filter((f) => f.endsWith('.test.ts'))
        .map((f) => read(`${dir}/${f}`))
        .join('\n');
      expect(text).toMatch(/\bdescribe\w*Contract\(/);
    },
  );
});

describe('the website', () => {
  const component = read('apps/site/src/components/Services.astro');
  const experimentalNote = read('apps/site/src/components/EarlyServices.astro');
  // The services section is on the Mac app's page.
  const page = read('apps/site/src/pages/app.astro');
  const list = read('apps/site/src/services.ts');

  /** Every file the site is built from, as text (no images). */
  const siteText = (): [string, string][] => {
    const out: [string, string][] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
        const path = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(path);
        else if (/\.(astro|ts|mjs|js|md|html|json|txt|xml|webmanifest|svg)$/.test(e.name))
          out.push([path, read(path)]);
      }
    };
    walk('apps/site/src');
    walk('apps/site/public');
    out.push(['apps/site/README.md', read('apps/site/README.md')]);
    return out;
  };

  it('renders the compatibility section from the services list', () => {
    expect(list).toMatch(/from '@strukt\/shared\/services'/);
    expect(component).toMatch(/from '\.\.\/services'/);
    expect(page).toMatch(/from '\.\.\/components\/Services\.astro'/);
    expect(page).toMatch(/<Services \/>/);
    expect(JSON.parse(read('apps/site/package.json')).dependencies['@strukt/shared']).toBe('workspace:*');
  });

  it('lists only Ready services, and every one of them', async () => {
    const { siteServices, siteGroups, readyNames } = await import('../../apps/site/src/services');
    const ready = SERVICES.filter((s) => s.status === 'tested');
    expect(siteServices.map((s) => s.id)).toEqual(ready.map((s) => s.id));
    expect(siteGroups.flatMap((g) => g.services.map((s) => s.id)).sort()).toEqual(
      ready.map((s) => s.id).sort(),
    );
    for (const g of siteGroups) expect(g.services.length, g.id).toBeGreaterThan(0);
    // Experimental entries never join the main grid.
    expect(siteServices.some((s) => s.status === 'experimental')).toBe(false);
    // "Claude, GitHub and Linear" today.
    for (const name of new Set(ready.map((s) => s.name))) expect(readyNames).toContain(name);
    // The component reads only the Ready list, never the whole one.
    expect(component).not.toMatch(/\bSERVICES\b/);
    expect(page).not.toMatch(/\bSERVICES\b/);
  });

  it('names experimental integrations only in their own note, and only the ones that ship', async () => {
    const { siteExperimental, EXPERIMENTAL_NOTE } = await import('../../apps/site/src/services');
    expect(siteExperimental.map((s) => s.id)).toEqual(shippedExperimental().map((s) => s.id));
    expect(siteExperimental.some((s) => s.planned)).toBe(false);
    expect(EXPERIMENTAL_NOTE).toBe('Early integrations you can turn on in Settings. Not checked on release.');
    // The note reads only the experimental list, renders nothing without one, and sits after
    // the main grid, never inside it.
    expect(experimentalNote).toMatch(/siteExperimental/);
    expect(experimentalNote).toMatch(/siteExperimental\.length > 0 &&/);
    expect(experimentalNote).not.toMatch(/\bsiteServices\b|\bSERVICES\b/);
    expect(component).not.toMatch(/siteExperimental/);
    expect(page).toMatch(/from '\.\.\/components\/EarlyServices\.astro'/);
    expect(page.indexOf('<EarlyServices />')).toBeGreaterThan(page.indexOf('<Services />'));
  });

  it('shows each Ready service with its own logo', async () => {
    const { siteServices, logoOf } = await import('../../apps/site/src/services');
    for (const s of siteServices) expect(logoOf(s.id)?.path, s.id).toMatch(/^[Mm]/);
  });

  it('names no service that isn’t Ready, and no status but Ready, anywhere on the site', () => {
    const readyNames = new Set(SERVICES.filter((s) => s.status === 'tested').map((s) => s.name));
    // Claude is the agent Strukt runs on, so the site names it whatever its Ready status. Its
    // routes (API key, CLI, clouds) still only show in the services list once Ready.
    readyNames.add('Claude');
    const others = new Set(
      SERVICES.filter((s) => s.status !== 'tested')
        .flatMap((s) => [s.name, ...(s.via ? [s.via] : [])])
        .filter((n) => !readyNames.has(n) && n !== 'Other trackers'),
    );
    // The services Strukt knows through MCP but hasn't tested, and the clouds Claude runs on.
    for (const n of [
      'Jira',
      'GitLab',
      'Bitbucket',
      'Bedrock',
      'Vertex',
      'GitHub Enterprise',
      'Codex',
      'Notion',
      'Slack',
    ])
      others.add(n);
    const labels = Object.values(SERVICE_STATUS_LABELS).filter((l) => l !== SERVICE_STATUS_LABELS.tested);
    // Experimental names that ship, and their label, may show in the Experimental note only.
    const experimentalNames = new Set(
      shippedExperimental().flatMap((s) => [s.name, ...(s.via ? [s.via] : [])]),
    );
    const inNote = (path: string) => path.endsWith('/EarlyServices.astro');
    for (const [path, text] of siteText()) {
      for (const n of others)
        if (!(inNote(path) && experimentalNames.has(n))) expect(text, `${path} names ${n}`).not.toContain(n);
      // As a word: `siteExperimental` in code isn't the label.
      for (const l of labels)
        if (!(inNote(path) && l === SERVICE_STATUS_LABELS.experimental))
          expect(text, `${path} says ${l}`).not.toMatch(
            new RegExp(`\\b${l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`),
          );
    }
  });

  it('writes no service or status of its own', () => {
    for (const label of Object.values(SERVICE_STATUS_LABELS)) {
      expect(component).not.toContain(`>${label}<`);
      expect(page).not.toContain(label);
    }
    for (const name of new Set(SERVICES.map((s) => s.name))) {
      expect(component, `Services.astro names ${name}`).not.toContain(name);
      expect(experimentalNote, `EarlyServices.astro names ${name}`).not.toContain(name);
    }
    expect(experimentalNote).not.toContain('>Experimental<');
  });

  it('names only the app’s optional features as ones you can switch off', () => {
    const line = page.split('\n').find((l) => l.includes('Only the features you use'))!;
    for (const f of FEATURES) expect(line, f.id).toContain(f.label.replace(/ and queue$/, ''));
    expect(line).not.toMatch(/dashboards/i);
  });

  it('leads with the tested services, then says any other MCP server connects', async () => {
    const { MCP_LINE, readyNames } = await import('../../apps/site/src/services');
    expect(MCP_LINE).toBe(
      `${readyNames} are tested against the real service. Connect any other MCP server and Strukt reads what it offers and brings it into Work, chats and dashboards where it can.`,
    );
    // Right under the title, before the cards. The Claude CLI note stays below them.
    const title = page.indexOf('<h2>Works with your services</h2>');
    const line = page.indexOf('<p>{MCP_LINE}</p>');
    expect(title).toBeGreaterThan(-1);
    expect(line).toBeGreaterThan(title);
    expect(page.slice(title, line)).not.toMatch(/<(p|ul|Services)\b/);
    expect(page.indexOf('<Services />')).toBeGreaterThan(line);
    expect(page.indexOf('Connect through the Claude CLI')).toBeGreaterThan(page.indexOf('<Services />'));
  });
});

describe('the app', () => {
  const connections = read('apps/ui/src/work/Integrations.tsx');

  it('labels Settings › Connections from the services list, like the website', () => {
    expect(connections).toMatch(/serviceForProvider\(/);
    expect(connections).toMatch(/SERVICE_STATUS_LABELS\[/);
    for (const label of Object.values(SERVICE_STATUS_LABELS))
      expect(connections, `Integrations.tsx writes "${label}"`).not.toContain(`'${label}'`);
  });

  it('finds the entry for each built-in provider, and Claude’s by how it is reached', () => {
    expect(serviceForProvider('github')?.id).toBe('github');
    expect(serviceForProvider('linear')?.id).toBe('linear');
    expect(serviceForProvider('claude')?.id).toBe('claude-api-key');
    expect(serviceForProvider('claude', 'api_key')?.id).toBe('claude-api-key');
    expect(serviceForProvider('claude', 'claude_cli')?.id).toBe('claude-cli');
    expect(serviceForProvider('mcp:acme')).toBeNull();
  });

  it('calls a service Ready only with a contract suite and a release check', () => {
    expect(SERVICE_STATUS_LABELS.tested).toBe('Ready');
    for (const s of SERVICES.filter((e) => SERVICE_STATUS_LABELS[e.status] === 'Ready')) {
      expect(s.provider, s.id).toBeTruthy();
      expect(s.check, s.id).toBeTruthy();
    }
  });

  it('calls a service Ready only when its real run passed (decision 20)', () => {
    for (const s of SERVICES.filter((e) => e.status === 'tested'))
      expect(s.evidence?.status, s.id).toBe('verified_real');
    // Only GitHub, Linear and Claude may ever be Ready.
    for (const s of SERVICES.filter((e) => e.status === 'tested'))
      expect(['GitHub', 'Linear', 'Claude'], s.id).toContain(s.name);
    // Never an MCP route, except Linear's (owner's answer of 9 November 2026).
    expect(SERVICES.find((e) => e.id === MCP_READY)?.status).toBe('tested');
    const mcpRoutes = SERVICES.filter(isMcpRoute);
    expect(mcpRoutes.map((s) => s.id)).toContain(MCP_READY);
    for (const s of mcpRoutes.filter((e) => e.id !== MCP_READY)) expect(s.status, s.id).not.toBe('tested');
  });
});

describe('the user guide', () => {
  it('leaves out the services the owner keeps unlisted, like Jira', () => {
    const guide = read('docs/user/services.md');
    for (const id of UNLISTED_SERVICE_IDS) {
      const s = SERVICES.find((e) => e.id === id)!;
      expect(s.status, id).not.toBe('tested');
      expect(guide, `services.md lists ${id}`).not.toContain(`| ${s.name}`);
    }
    expect(guide).toContain('The website lists only the Ready ones');
  });

  it('lists experimental entries in their own table, and planned ones as not built', () => {
    const guide = read('docs/user/services.md');
    const [checked, experimental = ''] = guide.split('## Experimental');
    for (const s of SERVICES.filter((e) => e.status === 'experimental')) {
      expect(checked, `${s.id} is in a checked table`).not.toMatch(new RegExp(`\\| ${s.name}\\s`));
      expect(experimental, s.id).toContain(s.name);
    }
    // Planned entries say so. Codex shipped (D25), so none may be planned today.
    if (SERVICES.some((e) => e.planned)) expect(experimental).toContain('Not built yet');
    else expect(experimental).not.toContain('Not built yet');
    // Jira stays out (decision 11).
    expect(guide).not.toContain('Jira');
  });
});

describe('the tested mark on an MCP server’s card', () => {
  it('calls a recognized service tested only when its services list entry is Ready', () => {
    for (const [names, id] of [
      [['Jira', 'uvx mcp-atlassian'], 'jira'],
      [['Linear', 'https://mcp.linear.app/mcp'], 'linear-mcp'],
    ] as const) {
      const match = mcpServiceOf({ names })!;
      expect(match.tested, id).toBe(SERVICES.find((s) => s.id === id)!.status === 'tested');
      // No note either way: only a tested service gets a mark (ADR 0040).
      expect(Object.keys(match).sort()).toEqual(['name', 'tested']);
    }
    // A registry namespace names where it is published, not the service.
    expect(mcpServiceOf({ names: ['Team tools', 'io.github.example/tools'] })).toBeNull();
    expect(mcpServiceOf({ names: ['io.github.makenotion/notion-mcp-server'] })?.name).toBe('Notion');
    // A service with no entry of its own through MCP is never called tested.
    for (const name of ['GitLab', 'Bitbucket', 'Notion', 'Slack', 'GitHub'])
      expect(mcpServiceOf({ names: [name] }), name).toMatchObject({ name, tested: false });
  });
});

describe('the release steps', () => {
  it('share one heading between the checks, the tag and the notes', () => {
    expect(SERVICES_HEADING).toBe(NOTES_HEADING);
  });

  it('runs the checks before tagging, skips them without credentials, and keeps them in the tag', () => {
    const release = read('tooling/scripts/release.mjs');
    expect(release).toContain('release:services');
    expect(release).toContain('notCheckedSection(');
    expect(release).toContain('no credentials where the release started');
    expect(release).toContain('--cleanup=verbatim');
    // A re-run for a tag already on this commit exits before any check runs.
    expect(release.indexOf('Nothing to tag.')).toBeLessThan(release.indexOf("'release:services'"));
    expect(JSON.parse(read('package.json')).scripts['release:services']).toMatch(/service-checks\.ts$/);
  });

  it('adds the checks to the notes from the tag’s message', () => {
    expect(read('.github/workflows/release.yml')).toMatch(/release-notes\.mjs "\$VERSION" --tag-message/);
    const results = checksNotes(
      [{ id: 'github', name: 'GitHub', status: 'failed', note: 'Connect: refused.', steps: [] }],
      { date: new Date('2026-11-07T00:00:00Z') },
    );
    const section = servicesSection(`Strukt 1.0.0\n\n${results}`);
    expect(section).toBe(results.trim());
    expect(servicesWarning(section)).toMatch(/failed/);
  });

  it('says Not checked, with a warning, when the tag has no results', () => {
    const section = servicesSection('Strukt 1.0.0');
    expect(section).toMatch(/^### Tested services\n\n\*\*Not checked\*\* for this version: /);
    expect(servicesWarning(section)).toMatch(/not checked/);
    expect(servicesWarning(notCheckedSection('why.'))).toMatch(/not checked/);
    expect(servicesWarning('### Tested services\n\n| Claude | Passed | Connect passed |')).toBeNull();
  });
});
