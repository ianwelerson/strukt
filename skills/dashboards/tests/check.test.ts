// check-spec refuses what a published page can't run, in the app's words, and the three commands
// work on a project: a dry run turns acme-shop's ops.json into a page in a scratch folder.
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { capabilitiesOf, checkSpec } from '../src/scripts/check';
import { buildCommand, checkCommand, stateCommand } from '../src/scripts/cli';
import { emptyState } from '../src/scripts/state';
import { acmeSpec, skillRoot } from './helpers';
import { acmeShop } from '../../shared/tests/helpers';

const mapped = { ...emptyState(), connectors: { 'acme-ops': 'Acme Ops' } };
const marks = Object.fromEntries(
  ['list_deploys', 'service_status', 'list_incidents', 'daily_metrics', 'error_budget', 'support_queue'].map(
    (t) => [`acme-ops/${t}`, { readOnlyHint: true }],
  ),
);

describe('check-spec', () => {
  it('passes acme-shop’s dashboards once their server has a connector', () => {
    for (const id of ['ops', 'sales'] as const) {
      const r = checkSpec({ json: acmeSpec(id), state: mapped, tools: marks });
      expect(r.problems).toEqual([]);
      expect(r.ok).toBe(true);
    }
    const r = checkSpec({ json: acmeSpec('ops'), state: mapped, tools: marks });
    expect(capabilitiesOf(r)).toEqual({
      mcp: {
        servers: [
          {
            server: 'Acme Ops',
            tools: [
              'daily_metrics',
              'error_budget',
              'list_deploys',
              'list_incidents',
              'service_status',
              'support_queue',
            ],
          },
        ],
      },
      desktop: {},
    });
  });

  it('asks for a connector for each unmapped server', () => {
    const r = checkSpec({ json: acmeSpec('sales'), state: emptyState(), tools: marks });
    expect(r.ok).toBe(false);
    expect(r.unmapped).toEqual(['acme-ops']);
    expect(r.problems).toContain('acme-ops has no connector yet. Choose which connector reads it.');
  });

  it('refuses tools marked as writing, and asks about unmarked ones', () => {
    const spec = acmeSpec('sales') as { sources: Record<string, { tool: string }> };
    spec.sources.metrics!.tool = 'rollback_deploy';
    const destructive = checkSpec({
      json: spec,
      state: mapped,
      tools: { 'acme-ops/rollback_deploy': { destructiveHint: true } },
    });
    expect(destructive.problems).toEqual([
      'sources.metrics: rollback_deploy is marked as changing data, so a dashboard never calls it.',
    ]);
    const notRead = checkSpec({
      json: spec,
      state: mapped,
      tools: { 'acme-ops/rollback_deploy': { readOnlyHint: false } },
    });
    expect(notRead.problems[0]).toContain('is marked as not read-only');
    const unmarked = checkSpec({ json: spec, state: mapped });
    expect(unmarked.unconfirmed).toEqual(['acme-ops/rollback_deploy']);
    const confirmed = checkSpec({
      json: spec,
      state: { ...mapped, confirmedReads: ['acme-ops/rollback_deploy'] },
    });
    expect(confirmed.ok).toBe(true);
  });

  it('refuses secrets in arguments with the spec’s own words', () => {
    const spec = acmeSpec('sales') as { sources: Record<string, { args: Record<string, unknown> }> };
    spec.sources.metrics!.args = { token: 'ghp' + '_abcdefghijklmnopqrstuvwxyz0123456789' };
    const r = checkSpec({ json: spec, state: mapped, tools: marks });
    expect(r.ok).toBe(false);
    expect(r.problems.join('\n')).toMatch(/secret/i);
  });

  it('needs values for env templates, and refuses a secret in them', () => {
    const spec = acmeSpec('sales') as { sources: Record<string, { args: Record<string, unknown> }> };
    spec.sources.metrics!.args = { base: '{{env.Main.url}}' };
    expect(checkSpec({ json: spec, state: mapped, tools: marks }).problems).toEqual([
      'The spec uses {{env.main.…}}, and no value for main is set.',
    ]);
    const withEnv = {
      ...mapped,
      env: { main: { name: 'Main', url: 'https://acme.example.com', branch: 'main' } },
    };
    expect(checkSpec({ json: spec, state: withEnv, tools: marks }).ok).toBe(true);
    const leaky = {
      ...mapped,
      env: {
        main: {
          name: 'Main',
          url: 'https://x.example.com/?k=sk-' + 'ant-abcdefghijklmnopqrstuvwxyz',
          branch: 'main',
        },
      },
    };
    expect(checkSpec({ json: spec, state: leaky, tools: marks }).problems.join('\n')).toMatch(
      /looks like a secret/,
    );
  });

  it('refuses resources and other projects’ servers', () => {
    const spec = acmeSpec('sales') as { sources: Record<string, Record<string, unknown>> };
    spec.sources.metrics = {
      server: 'acme-ops',
      resource: 'file:///metrics.json',
      read: { from: 'structured', path: '$' },
    };
    expect(checkSpec({ json: spec, state: mapped }).problems[0]).toContain(
      'a published page reads tools only',
    );
  });

  it('declares sample, db and user only for a spec that needs them', () => {
    const r = checkSpec({
      json: {
        version: 1,
        id: 'mk',
        title: 'Model and keep',
        sources: {
          a: { server: 'n', tool: 'notes', read: { from: 'model', fields: ['x'] } },
          b: { server: 'n', tool: 'queue', read: { from: 'structured', path: '$' }, keep: '7d' },
        },
        widgets: [
          {
            id: 'w',
            type: 'table',
            x: 0,
            y: 0,
            w: 6,
            h: 3,
            data: { source: 'a' },
            props: { label: 'A', columns: [{ field: 'x', label: 'X' }] },
          },
          {
            id: 'v',
            type: 'stat',
            x: 6,
            y: 0,
            w: 3,
            h: 2,
            data: { source: 'b', reduce: 'count' },
            props: { label: 'B' },
          },
        ],
      },
      state: { ...emptyState(), connectors: { n: 'Notes' }, confirmedReads: ['n/notes', 'n/queue'] },
    });
    expect(Object.keys(capabilitiesOf(r)).sort()).toEqual(['db', 'desktop', 'mcp', 'sample', 'user']);
  });
});

describe('the commands, on a copy of acme-shop', () => {
  const project = () => {
    const dir = mkdtempSync(join(os.tmpdir(), 'acme-'));
    cpSync(join(acmeShop, '.strukt'), join(dir, '.strukt'), { recursive: true });
    return dir;
  };
  const run = (cmd: typeof checkCommand, args: string[], skillDir = join(skillRoot, 'dist/dashboards')) => {
    let out = '';
    const code = cmd(args, { out: (s) => (out += s), skillDir, now: () => new Date('2026-11-29T12:00:00Z') });
    return { code, json: JSON.parse(out) as Record<string, unknown> };
  };

  it('maps a connector, checks, builds a page and remembers its link', () => {
    const dir = project();
    const spec = join(dir, '.strukt/dashboards/ops.json');
    const marksFile = join(dir, 'marks.json');
    writeFileSync(marksFile, JSON.stringify(marks));
    expect(run(checkCommand, [spec, '--tools', marksFile]).json.unmapped).toEqual(['acme-ops']);
    expect(run(stateCommand, [spec, 'connector', 'acme-ops', 'Acme Ops']).code).toBe(0);
    expect(existsSync(join(dir, '.strukt/local/skills/dashboards.json'))).toBe(true);
    expect(run(checkCommand, [spec, '--tools', marksFile]).code).toBe(0);
    // A built skill folder: the page's assets come from it.
    const skillDir = mkdtempSync(join(os.tmpdir(), 'skill-'));
    cpSync(join(skillRoot, 'tests/fixtures/assets'), join(skillDir, 'assets'), { recursive: true });
    const built = run(buildCommand, [spec, '--out', join(dir, 'page'), '--tools', marksFile], skillDir);
    expect(built.code).toBe(0);
    expect(built.json).toMatchObject({
      ok: true,
      title: 'Production',
      icon: 'chart',
      url: null,
      upToDate: false,
    });
    const html = readFileSync(built.json.file_path as string, 'utf8');
    expect(html).toContain('<title>Production</title>');
    expect(html).toContain('"connectors":{"acme-ops":"Acme Ops"}');
    expect(html).toContain('"specPath":".strukt/dashboards/ops.json"');
    expect(Object.keys(built.json.files as object)).toEqual(['page.js', 'page.css']);
    const link = 'https://claude.ai/artifact/abc123';
    expect(run(stateCommand, [spec, 'published', 'ops', link]).code).toBe(0);
    const again = run(buildCommand, [spec, '--out', join(dir, 'page'), '--tools', marksFile], skillDir);
    expect(again.json).toMatchObject({ url: link, upToDate: true });
  });

  it('refuses a link that isn’t a claude.ai one, and an unknown command', () => {
    const dir = project();
    const spec = join(dir, '.strukt/dashboards/ops.json');
    expect(run(stateCommand, [spec, 'published', 'ops', 'https://evil.example.com']).code).toBe(1);
    expect(run(stateCommand, [spec, 'nope']).json.problems).toEqual([
      'No command nope. Use show, connector, env, confirm-read or published.',
    ]);
    expect(run(checkCommand, [join(dir, 'missing.json')]).json.problems).toEqual([
      `${join(dir, 'missing.json')} doesn’t exist.`,
    ]);
  });
});
