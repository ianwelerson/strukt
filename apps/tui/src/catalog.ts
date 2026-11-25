/**
 * Every procedure of the daemon's router, as the dashboard needs it: what it is called, its
 * tier and its input fields. Generated from the router into catalog.json; a test fails when
 * it is out of date (regenerate with `pnpm --filter @strukt/tui catalog`).
 */
import data from './catalog.json' with { type: 'json' };

export type Tier = 'read' | 'confirm' | 'never';
export type FieldKind = 'text' | 'number' | 'boolean' | 'choice' | 'list' | 'json' | 'value';

export interface Field {
  key: string;
  kind: FieldKind;
  required: boolean;
  choices?: string[];
}

export interface CatalogEntry {
  path: string;
  kind: 'query' | 'mutation' | 'subscription';
  tier: Tier;
  title: string;
  description: string;
  ui: string;
  cli: string;
  fields: Field[];
}

export const CATALOG = data as CatalogEntry[];

const byPath = new Map(CATALOG.map((e) => [e.path, e]));

export function entryOf(path: string): CatalogEntry {
  const entry = byPath.get(path);
  if (!entry) throw new Error(`The daemon has no ${path}.`);
  return entry;
}
