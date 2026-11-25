/**
 * Builds the procedure catalog from the router (tests and `pnpm --filter @strukt/tui catalog`
 * only). The dashboard itself reads the generated catalog.json, so it never loads the router,
 * the database or native drivers.
 */
import { listProcedures, type ProcedureInfo } from '@strukt/api';
import type { ZodType } from 'zod';
import type { CatalogEntry, Field } from './catalog';

type Def = {
  type: string;
  innerType?: ZodType;
  element?: ZodType;
  entries?: Record<string, string>;
};

const def = (schema: ZodType) => (schema as unknown as { def: Def }).def;

function unwrap(schema: ZodType): { core: ZodType; required: boolean } {
  let core = schema;
  let required = true;
  for (;;) {
    const d = def(core);
    if (
      ['default', 'prefault', 'optional', 'nullable', 'catch', 'readonly'].includes(d.type) &&
      d.innerType
    ) {
      if (d.type !== 'readonly') required = false;
      core = d.innerType;
      continue;
    }
    return { core, required };
  }
}

function fieldsOf(schema: ZodType | undefined): Field[] {
  if (!schema) return [];
  const { core } = unwrap(schema);
  if (def(core).type !== 'object') return [];
  const shape = (core as unknown as { shape: Record<string, ZodType> }).shape;
  return Object.entries(shape)
    .filter(([key]) => key !== 'lastEventId' && key !== 'showsNotifications')
    .map(([key, schema]) => {
      const { core, required } = unwrap(schema);
      const d = def(core);
      switch (d.type) {
        case 'string':
          return { key, kind: 'text', required };
        case 'number':
          return { key, kind: 'number', required };
        case 'boolean':
          return { key, kind: 'boolean', required };
        case 'enum':
          return { key, kind: 'choice', required, choices: Object.values(d.entries ?? {}) };
        case 'array': {
          const el = d.element ? def(unwrap(d.element).core).type : '';
          return { key, kind: el === 'string' || el === 'enum' ? 'list' : 'json', required };
        }
        case 'unknown':
        case 'any':
          return { key, kind: 'value', required };
        default:
          return { key, kind: 'json', required };
      }
    });
}

export function buildCatalog(procedures: ProcedureInfo[] = listProcedures()): CatalogEntry[] {
  return procedures.map((p) => {
    const meta = p.meta as Required<NonNullable<ProcedureInfo['meta']>>;
    return {
      path: p.path,
      kind: p.kind as CatalogEntry['kind'],
      tier: meta.tier,
      title: meta.title,
      description: meta.description,
      ui: meta.ui,
      cli: meta.cli,
      // A secret field (an API key) is never typed into the dashboard, where it would show.
      fields: fieldsOf(p.input).filter((f) => f.key !== p.meta?.secret),
    };
  });
}
