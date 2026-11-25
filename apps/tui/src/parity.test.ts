/**
 * Parity, extended to the dashboard: every app action (each mutation in the router) has a key
 * in one of the dashboard's views, and every procedure has a CLI command. The CLI's own parity
 * test checks each command exists in `strukt`.
 */
import { listProcedures } from '@strukt/api';
import { describe, expect, it } from 'vitest';
import { CATALOG } from './catalog';
import { buildCatalog } from './catalog-build';
import { AUTOMATIC, keyProblems, VIEWS } from './keymap';

const procedures = listProcedures();
const keyed = new Map<string, string[]>();
for (const view of VIEWS)
  for (const b of view.bindings) keyed.set(b.path, [...(keyed.get(b.path) ?? []), `${view.id}: ${b.keys}`]);

describe('dashboard parity', () => {
  it('has a catalog that matches the router (regenerate: pnpm --filter @strukt/tui catalog)', () => {
    expect(CATALOG).toEqual(buildCatalog());
  });

  it.each(procedures.filter((p) => p.kind === 'mutation').map((p) => [p.path] as const))(
    '%s has a dashboard key and a CLI command',
    (path) => {
      const p = procedures.find((x) => x.path === path)!;
      expect(p.meta?.cli?.trim(), 'CLI command').toBeTruthy();
      if (AUTOMATIC[path]) {
        expect(keyed.has(path), `${path} is automatic and also has a key`).toBe(false);
        return;
      }
      expect(keyed.get(path), `${path} has no key in any view (apps/tui/src/keymap.ts)`).toBeDefined();
    },
  );

  it('gives every read and stream a CLI command, and the command palette lists them all', () => {
    for (const p of procedures) expect(p.meta?.cli?.trim(), p.path).toBeTruthy();
    expect(CATALOG.map((e) => e.path)).toEqual(procedures.map((p) => p.path));
  });

  it('only binds actions the router has, and only automatic ones that exist', () => {
    const mutations = new Set(procedures.filter((p) => p.kind === 'mutation').map((p) => p.path));
    for (const path of keyed.keys())
      expect(mutations, `${path} is bound but is not an action`).toContain(path);
    for (const path of Object.keys(AUTOMATIC)) expect(mutations).toContain(path);
  });

  it('has no clashing keys in any view', () => {
    expect(VIEWS.flatMap(keyProblems)).toEqual([]);
    expect(new Set(VIEWS.map((v) => v.key)).size).toBe(VIEWS.length);
  });
});
