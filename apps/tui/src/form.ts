/**
 * Turning an action's input fields into a form and back. Fields the selected row already
 * knows (its space, its PR) are filled in; `confirmed` is set only by your confirmation.
 */
import type { CatalogEntry, Field } from './catalog';

/** What the selected row tells an action: `spaceId`, `codeReviewId`, `projectId`… */
export type Context = Record<string, string | number | boolean | null | undefined>;

/** Fields your confirmation answers, never typed in a form. */
const CONFIRM_FIELDS = new Set(['confirmed']);

export interface FormState {
  fields: Field[];
  values: Record<string, string>;
}

export function formFields(entry: CatalogEntry): Field[] {
  return entry.fields.filter((f) => !CONFIRM_FIELDS.has(f.key));
}

export function startForm(entry: CatalogEntry, context: Context): FormState {
  const fields = formFields(entry);
  const values: Record<string, string> = {};
  for (const f of fields) {
    const v = context[f.key];
    values[f.key] = v === null || v === undefined ? '' : String(v);
  }
  return { fields, values };
}

/** Required fields still empty: the form opens only when there are some, or optional ones. */
export function missing(form: FormState): Field[] {
  return form.fields.filter((f) => f.required && !form.values[f.key]?.trim());
}

function parseValue(f: Field, raw: string): unknown {
  const text = raw.trim();
  switch (f.kind) {
    case 'number': {
      const n = Number(text);
      if (!Number.isFinite(n)) throw new Error(`${f.key} needs a number.`);
      return n;
    }
    case 'boolean':
      if (/^(y|yes|true|on|1)$/i.test(text)) return true;
      if (/^(n|no|false|off|0)$/i.test(text)) return false;
      throw new Error(`${f.key} needs yes or no.`);
    case 'choice':
      if (f.choices && !f.choices.includes(text))
        throw new Error(`${f.key} is one of: ${f.choices.join(', ')}.`);
      return text;
    case 'list':
      return text
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    case 'json':
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`${f.key} needs JSON.`);
      }
    case 'value':
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    default:
      return raw;
  }
}

/** The input to send, or an error naming the field to fix. */
export function buildInput(entry: CatalogEntry, form: FormState, confirmed: boolean): unknown {
  if (!entry.fields.length) return undefined;
  const input: Record<string, unknown> = {};
  for (const f of form.fields) {
    const raw = form.values[f.key] ?? '';
    if (!raw.trim()) {
      if (f.required) throw new Error(`Fill in ${f.key}.`);
      continue;
    }
    input[f.key] = parseValue(f, raw);
  }
  for (const f of entry.fields) if (CONFIRM_FIELDS.has(f.key)) input[f.key] = confirmed;
  return input;
}

/** What a field takes, shown next to it. */
export function hint(f: Field): string {
  switch (f.kind) {
    case 'number':
      return 'a number';
    case 'boolean':
      return 'yes or no';
    case 'choice':
      return f.choices?.join(' | ') ?? '';
    case 'list':
      return 'comma separated';
    case 'json':
      return 'JSON';
    default:
      return '';
  }
}
