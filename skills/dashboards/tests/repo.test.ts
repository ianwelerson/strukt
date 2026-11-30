// A repo that has never used Strukt: the skill writes the generated .gitignore before anything goes
// into .strukt/local/, and adds each server to .strukt/mcp.json as a URL Strukt for Mac and Strukt
// for Orca can read, with no secret and without touching an entry that is already there.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProjectMcpFile, STRUKT_GITIGNORE } from '@strukt/shared';
import { checkSpec } from '../src/scripts/check';
import { checkCommand, repoCommand, stateCommand } from '../src/scripts/cli';
import { serverProblem } from '../src/scripts/repo';
import { emptyState } from '../src/scripts/state';
import { acmeSpec, skillRoot } from './helpers';

/** A fresh repo with only the spec the skill just wrote. */
function freshRepo() {
  const root = mkdtempSync(join(os.tmpdir(), 'skill-fresh-'));
  mkdirSync(join(root, '.strukt', 'dashboards'), { recursive: true });
  const spec = join(root, '.strukt', 'dashboards', 'sales.json');
  writeFileSync(spec, JSON.stringify(acmeSpec('sales')));
  return { root, spec };
}

function run(cmd: typeof repoCommand, args: string[]) {
  let text = '';
  const code = cmd(args, { out: (s) => (text += s), skillDir: skillRoot });
  return { code, json: JSON.parse(text) as Record<string, unknown> };
}

describe('a repo without Strukt', () => {
  it('gets the generated .gitignore before the local state is written', () => {
    const { root, spec } = freshRepo();
    expect(run(stateCommand, [spec, 'connector', 'acme-ops', 'Acme Ops']).code).toBe(0);
    expect(readFileSync(join(root, '.strukt', '.gitignore'), 'utf8')).toBe(STRUKT_GITIGNORE);
    expect(existsSync(join(root, '.strukt', 'local', 'skills', 'dashboards.json'))).toBe(true);
  });

  it('never replaces a .gitignore the repo already has', () => {
    const { root, spec } = freshRepo();
    writeFileSync(join(root, '.strukt', '.gitignore'), 'local/\nmine\n');
    expect(run(repoCommand, [spec, 'show']).json.gitignore).toBe('present');
    expect(readFileSync(join(root, '.strukt', '.gitignore'), 'utf8')).toBe('local/\nmine\n');
  });

  it('lists the servers .strukt/mcp.json is missing, then adds one Strukt can read', () => {
    const { root, spec } = freshRepo();
    const shown = run(repoCommand, [spec, 'show']);
    expect(shown.json).toMatchObject({ ok: true, gitignore: 'written', servers: [], missing: ['acme-ops'] });

    const added = run(repoCommand, [spec, 'server', 'acme-ops', 'https://mcp.acme.test/mcp', 'Acme', 'Ops']);
    expect(added.json).toMatchObject({ ok: true, added: 'acme-ops', servers: ['acme-ops'], missing: [] });
    const file = ProjectMcpFile.parse(JSON.parse(readFileSync(join(root, '.strukt', 'mcp.json'), 'utf8')));
    expect(file.servers['acme-ops']).toEqual({
      title: 'Acme Ops',
      url: 'https://mcp.acme.test/mcp',
      transport: 'http',
      auth: 'oauth',
    });
  });

  it('keeps an entry that is already there', () => {
    const { root, spec } = freshRepo();
    const mine = { version: 1, servers: { 'acme-ops': { command: 'node', args: ['acme.mjs'] } } };
    writeFileSync(join(root, '.strukt', 'mcp.json'), JSON.stringify(mine));
    const r = run(repoCommand, [spec, 'server', 'acme-ops', 'https://mcp.acme.test/mcp']);
    expect(r.json).toMatchObject({ ok: true, added: null, missing: [] });
    expect(JSON.parse(readFileSync(join(root, '.strukt', 'mcp.json'), 'utf8'))).toEqual(mine);
  });

  it('refuses a URL with a secret, a sign-in or a query in it', () => {
    expect(serverProblem('linear', 'http://mcp.acme.test/mcp')).toMatch(/https/);
    expect(serverProblem('linear', 'https://u:p@mcp.acme.test/mcp')).toMatch(/URL alone/);
    expect(serverProblem('linear', 'https://mcp.acme.test/mcp?key=1')).toMatch(/URL alone/);
    expect(
      serverProblem('linear', 'https://mcp.acme.test/sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123'),
    ).toMatch(/secret/);
    expect(serverProblem('Linear', 'https://mcp.acme.test/mcp')).toMatch(/server id/);
    expect(serverProblem('linear', 'https://mcp.acme.test/mcp')).toBeNull();
  });

  it('check-spec says which servers Strukt for Mac and Orca can’t read yet, without failing', () => {
    const marks = { 'acme-ops/daily_metrics': { readOnlyHint: true } };
    const state = { ...emptyState(), connectors: { 'acme-ops': 'Acme Ops' } };
    const spec = acmeSpec('sales');
    const tools = Object.fromEntries(
      Object.values((spec as { sources: Record<string, { tool: string }> }).sources).map((s) => [
        `acme-ops/${s.tool}`,
        { readOnlyHint: true },
      ]),
    );
    const missing = checkSpec({ json: spec, state, tools: { ...marks, ...tools } });
    expect(missing.ok).toBe(true);
    expect(missing.notInRepo).toEqual(['acme-ops']);
    expect(checkSpec({ json: spec, state, tools, repoServers: { 'acme-ops': {} } }).notInRepo).toEqual([]);

    const { spec: file } = freshRepo();
    expect(run(checkCommand, [file]).json.notInRepo).toEqual(['acme-ops']);
  });
});
