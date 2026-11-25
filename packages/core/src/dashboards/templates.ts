/**
 * Argument templates (spec v1): `{{now}}`, offsets like `{{now-7d}}`, `{{var.name}}` and a
 * project's environment values `{{env.Main.url}}`, `{{env.Main.name}}`, `{{env.Main.branch}}`.
 * Nothing else is ever expanded, and the spec already refused anything else at parse time.
 */
import { StruktError } from '@strukt/shared';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** An environment's values a template may use. */
export interface TemplateEnv {
  name: string;
  url: string | null;
  branch: string;
}

export interface TemplateContext {
  /** Epoch ms used for every `{{now…}}` in one refresh. */
  now: number;
  vars: Readonly<Record<string, string | number | boolean>>;
  /** The project's environment by name (case-insensitive); null when there is none. */
  env?: (name: string) => TemplateEnv | null;
  /**
   * Leave `{{now}}` forms as written: the call's identity, so the same call with a moving
   * time is still one call for deduplication.
   */
  keepTime?: boolean;
}

const TEMPLATE = /\{\{\s*([^{}]*?)\s*\}\}/g;
const WHOLE = /^\{\{\s*([^{}]*?)\s*\}\}$/;
const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 };

/** A template that can't be filled in, in plain words. */
export class TemplateError extends StruktError {
  constructor(message: string) {
    super('INVALID_INPUT', message);
  }
}

/** The value of one template reference (`now-7d`, `var.limit`, `env.Main.url`). */
function valueOf(ref: string, ctx: TemplateContext): string | number | boolean {
  if (ref === 'now') return new Date(ctx.now).toISOString();
  const offset = /^now([+-])(\d{1,4})([mhdw])$/.exec(ref);
  if (offset) {
    const ms = Number(offset[2]) * UNIT_MS[offset[3]!]!;
    return new Date(ctx.now + (offset[1] === '-' ? -ms : ms)).toISOString();
  }
  const ranged = /^now-var\.([A-Za-z_][\w-]{0,47})$/.exec(ref);
  if (ranged) {
    const span = spanOf(ranged[1]!, ctx);
    return new Date(ctx.now - Number(span.slice(0, -1)) * UNIT_MS[span.slice(-1)]!).toISOString();
  }
  if (ref.startsWith('var.')) {
    const name = ref.slice(4);
    if (!Object.hasOwn(ctx.vars, name)) throw new TemplateError(`The dashboard has no var named ${name}.`);
    return ctx.vars[name]!;
  }
  const env = /^env\.([A-Za-z0-9_-]{1,48})\.(url|name|branch)$/.exec(ref);
  if (env) {
    if (!ctx.env) throw new TemplateError(`{{${ref}}} needs a project: name one on the source.`);
    const found = ctx.env(env[1]!);
    if (!found) throw new TemplateError(`The project has no environment called ${env[1]}.`);
    const value = env[2] === 'url' ? found.url : env[2] === 'name' ? found.name : found.branch;
    if (value === null || value === '')
      throw new TemplateError(`The ${found.name} environment has no ${env[2] === 'url' ? 'URL' : env[2]}.`);
    return value;
  }
  throw new TemplateError(`{{${ref}}} isn't a template a dashboard can use.`);
}

/** The span a range var holds, like `7d`. */
function spanOf(name: string, ctx: TemplateContext): string {
  if (!Object.hasOwn(ctx.vars, name)) throw new TemplateError(`The dashboard has no var named ${name}.`);
  const span = String(ctx.vars[name]);
  if (!/^\d{1,4}[mhdw]$/.test(span)) throw new TemplateError(`${name} isn't a span like 24h or 7d.`);
  return span;
}

const isTime = (ref: string) => ref === 'now' || /^now[+-]/.test(ref);

/** A time template as the call's identity: `{{now-var.range}}` becomes `{{now-7d}}`, so each range is its own call. */
const keptTime = (ref: string, ctx: TemplateContext) => {
  const ranged = /^now-var\.(.+)$/.exec(ref);
  return ranged ? `{{now-${spanOf(ranged[1]!, ctx)}}}` : `{{${ref}}}`;
};

/** Expands one string. A string that is only `{{var.x}}` keeps the var's type (a number stays one). */
export function expandString(value: string, ctx: TemplateContext): string | number | boolean {
  const whole = WHOLE.exec(value);
  if (whole) {
    const ref = whole[1]!;
    if (ctx.keepTime && isTime(ref)) return keptTime(ref, ctx);
    return valueOf(ref, ctx);
  }
  return value.replace(TEMPLATE, (_match, ref: string) =>
    ctx.keepTime && isTime(ref) ? keptTime(ref, ctx) : String(valueOf(ref, ctx)),
  );
}

/** Expands every string in an argument tree; keys are never expanded. */
export function expandArgs(
  args: Readonly<Record<string, unknown>>,
  ctx: TemplateContext,
): Record<string, Json> {
  const walk = (v: unknown): Json => {
    if (typeof v === 'string') return expandString(v, ctx);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]));
    return v as Json;
  };
  return walk(args) as Record<string, Json>;
}

/** JSON with sorted keys, so equal arguments give equal keys. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(value ?? null);
}
