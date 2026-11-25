import type { ZodType } from 'zod';
import type { ProcedureMeta } from './meta';
import { StruktError } from '@strukt/shared';
import { appRouter } from './router';
import { createCallerFactory, type ApiContext } from './trpc';

export type ProcedureKind = 'query' | 'mutation' | 'subscription';

export interface ProcedureInfo {
  /** Dotted router path, e.g. `queue.addBrief`. */
  path: string;
  kind: ProcedureKind;
  /** Missing meta is a bug the parity test reports. */
  meta: Partial<ProcedureMeta> | undefined;
  /** The input schema, if the procedure takes input. */
  input: ZodType | undefined;
}

interface ProcedureDef {
  _def: { type: ProcedureKind; meta?: ProcedureMeta; inputs: unknown[] };
}

/**
 * Every procedure in the router with its meta and input schema: what the CLI, the TUI, Home's
 * tools and the parity test are generated from.
 */
export function listProcedures(router: { _def: { procedures: object } } = appRouter): ProcedureInfo[] {
  const procedures = router._def.procedures as Record<string, ProcedureDef>;
  return Object.entries(procedures).map(([path, p]) => ({
    path,
    kind: p._def.type,
    meta: p._def.meta,
    input: p._def.inputs[0] as ZodType | undefined,
  }));
}

/**
 * Runs any procedure by its dotted path with this context, the way a window would: input is
 * checked and errors are the same. Home's tools call the router through it.
 */
export function routerCall(ctx: ApiContext): (path: string, input: unknown) => Promise<unknown> {
  const caller = createCallerFactory(appRouter)(ctx) as unknown as Record<string, unknown>;
  return async (path, input) => {
    const fn = path
      .split('.')
      .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], caller);
    if (typeof fn !== 'function') throw new StruktError('NOT_FOUND', `There is no procedure ${path}.`);
    return (fn as (i: unknown) => Promise<unknown>)(input);
  };
}
