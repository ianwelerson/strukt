/**
 * The bridge checks each window call's input itself (engine.ts), before the daemon checks it
 * again with the procedure's zod input. This holds the two together: a field the bridge lets
 * through that the procedure doesn't take, or one the procedure takes that the bridge refuses,
 * fails here. Differences on purpose are listed in INTENDED with the reason.
 */
import { listProcedures, type ProcedureInfo } from '@strukt/api';
import { BRIDGE_QUERIES, BRIDGE_WRITES } from '@strukt/shared';
import { describe, expect, it } from 'vitest';
import { bridgeShape } from './engine';

type ZodType = NonNullable<ProcedureInfo['input']>;

interface ZodField {
  optional: boolean;
  values?: readonly unknown[];
}

type Def = { type: string; innerType?: ZodType; in?: ZodType; out?: ZodType; shape?: unknown };
const defOf = (s: ZodType) => (s as unknown as { _zod: { def: Def } })._zod.def;

/** The object under optional, default, nullable, pipe (transform) and the like. */
function objectOf(schema: ZodType | undefined): Record<string, ZodType> | null {
  let s = schema;
  for (let i = 0; s && i < 10; i++) {
    const d = defOf(s);
    if (d.type === 'object') return (s as unknown as { shape: Record<string, ZodType> }).shape;
    s = d.innerType ?? d.in;
  }
  return null;
}

/** The fixed values a field takes (an enum or literals), when it takes only those. */
function valuesOf(schema: ZodType): readonly unknown[] | undefined {
  let s: ZodType | undefined = schema;
  for (let i = 0; s && i < 10; i++) {
    const d = defOf(s) as Def & { entries?: Record<string, unknown>; values?: unknown[] };
    if (d.type === 'enum') return Object.values(d.entries!);
    if (d.type === 'literal') return d.values;
    if (d.type === 'optional' || d.type === 'default' || d.type === 'prefault' || d.type === 'readonly')
      s = d.innerType;
    else return undefined;
  }
  return undefined;
}

function zodFields(schema: ZodType | undefined): Record<string, ZodField> | null {
  if (!schema) return {};
  const shape = objectOf(schema);
  if (!shape) return null;
  return Object.fromEntries(
    Object.entries(shape).map(([k, f]) => {
      const values = valuesOf(f);
      // `z.unknown()` takes undefined too, but a value is still what it asks for.
      const bare = ['unknown', 'any'].includes(defOf(f).type);
      return [k, { optional: !bare && f.safeParse(undefined).success, ...(values ? { values } : {}) }];
    }),
  );
}

/**
 * Differences on purpose: `path field` → why. The bridge may be stricter than the procedure
 * (the window has no control for a field, or only some values are the window's to send). It is
 * never looser.
 */
const INTENDED: Record<string, string> = {
  'presence.beat idleMs':
    'The main process adds whether you are at the Mac. The window only says which space it shows.',
  'presence.beat focused': 'The main process adds whether a Strukt window has focus.',
  'dashboards.files.list projectId': 'The window always names the scope: a project, or null for Home.',
  'dashboards.files.save projectId': 'The window always names the scope: a project, or null for Home.',
  'dashboards.files.remove projectId': 'The window always names the scope: a project, or null for Home.',
  'dashboards.files.copy from': 'The window always names both scopes.',
  'dashboards.files.copy to': 'The window always names both scopes.',
};

/** Entries another change owns (the Keychain size limit on MCP secrets). Left as they are. */
const LEFT_ALONE = new Set(['mcp.add secrets', 'mcp.confirmFromRepo secrets', 'mcp.setSecret value']);

/** Shaped bridge entries whose procedure input isn't one object (a union): compared by hand. */
const notObjects: string[] = [];

function drift(kind: 'query' | 'write', path: string, input: ZodType | undefined): string[] {
  const bridge = bridgeShape(kind, path);
  if (!bridge) return [];
  const zod = zodFields(input);
  if (!zod) {
    notObjects.push(path);
    return [];
  }
  const out: string[] = [];
  for (const [k, b] of Object.entries(bridge)) {
    const z = zod[k];
    if (!z) out.push(`${path} ${k}: the bridge takes it, the procedure doesn't`);
    else {
      if (b.optional && !z.optional)
        out.push(`${path} ${k}: optional in the bridge, required by the procedure`);
      if (!b.optional && z.optional)
        out.push(`${path} ${k}: required by the bridge, optional in the procedure`);
      if (b.values && z.values) {
        const extra = b.values.filter((v) => !z.values!.includes(v));
        const missing = z.values.filter((v) => !b.values!.includes(v));
        if (extra.length)
          out.push(`${path} ${k}: the bridge takes ${extra.join(', ')}, the procedure doesn't`);
        if (missing.length)
          out.push(`${path} ${k}: the procedure takes ${missing.join(', ')}, the bridge doesn't`);
      }
    }
  }
  for (const k of Object.keys(zod))
    if (!bridge[k]) out.push(`${path} ${k}: the procedure takes it, the bridge doesn't`);
  return out.filter((d) => {
    const key = d.slice(0, d.indexOf(':'));
    return !INTENDED[key] && !LEFT_ALONE.has(key);
  });
}

describe('the bridge and the procedures it calls', () => {
  const procedures = new Map(listProcedures().map((p) => [p.path, p]));

  it('calls only procedures that exist, of the right kind', () => {
    for (const path of BRIDGE_QUERIES) expect(procedures.get(path)?.kind, path).toBe('query');
    for (const path of BRIDGE_WRITES) expect(procedures.get(path)?.kind, path).toBe('mutation');
  });

  it("checks each input the way the procedure's zod input does", () => {
    const found = [
      ...BRIDGE_WRITES.flatMap((p) => drift('write', p, procedures.get(p)?.input)),
      ...BRIDGE_QUERIES.flatMap((p) => drift('query', p, procedures.get(p)?.input)),
    ];
    expect(found).toEqual([]);
    // Every shaped entry was compared.
    expect(notObjects).toEqual([]);
  });

  it('lists only real differences as intended', () => {
    for (const key of Object.keys(INTENDED)) {
      const [path, field] = key.split(' ') as [string, string];
      const kind = (BRIDGE_WRITES as readonly string[]).includes(path) ? 'write' : 'query';
      const bridge = bridgeShape(kind, path) ?? {};
      const zod = zodFields(procedures.get(path)?.input) ?? {};
      const differs =
        Boolean(bridge[field]) !== Boolean(zod[field]) || bridge[field]?.optional !== zod[field]?.optional;
      expect(differs, key).toBe(true);
      // Stricter only: a field the procedure doesn't take is never let through.
      if (bridge[field]) expect(zod[field], key).toBeDefined();
    }
  });
});
