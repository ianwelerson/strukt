import { Option } from 'commander';
import type { ZodType } from 'zod';

/** How one input field becomes a command-line option. */
export interface FieldOption {
  key: string;
  flag: string;
  option: Option;
  /** Turns the raw option value into the input value. */
  parse: (raw: unknown) => unknown;
  /** `--no-<name>`: false for a yes-or-no field, null for a field that takes null (no assignee). */
  none?: Option;
}

type Def = {
  type: string;
  innerType?: ZodType;
  element?: ZodType;
  entries?: Record<string, string>;
  shape?: unknown;
};

function def(schema: ZodType): Def {
  return (schema as unknown as { def: Def }).def;
}

/** Strips default/optional/nullable wrappers. Returns the core schema and whether it is required. */
export function unwrap(schema: ZodType): { core: ZodType; required: boolean; nullable: boolean } {
  let core = schema;
  let required = true;
  let nullable = false;
  for (;;) {
    const d = def(core);
    if (
      ['default', 'prefault', 'optional', 'nullable', 'catch', 'readonly'].includes(d.type) &&
      d.innerType
    ) {
      if (d.type !== 'readonly') required = false;
      if (d.type === 'nullable') nullable = true;
      core = d.innerType;
      continue;
    }
    return { core, required, nullable };
  }
}

/** The fields of an object input (after unwrapping a default), or null when it isn't one. */
export function objectShape(schema: ZodType | undefined): Record<string, ZodType> | null {
  if (!schema) return null;
  const { core } = unwrap(schema);
  const d = def(core);
  if (d.type !== 'object') return null;
  return (core as unknown as { shape: Record<string, ZodType> }).shape;
}

export const kebab = (key: string) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function parseJsonValue(flag: string) {
  return (raw: unknown) => {
    if (typeof raw !== 'string') return raw;
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error(`${flag} needs JSON, for example ${flag} '{"a":1}'.`);
    }
  };
}

/** For free-form values: JSON when it parses (8, true, {"a":1}), otherwise the text itself. */
function jsonOrText(raw: unknown) {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** One option per input field: strings, numbers, booleans, enums and lists get typed flags; the rest take JSON. */
export function fieldOptions(schema: ZodType | undefined): FieldOption[] {
  const shape = objectShape(schema);
  if (!shape) return [];
  return (
    Object.entries(shape)
      // Set by clients only: reconnecting, and the app saying it shows notifications (ADR 0018).
      .filter(([key]) => key !== 'lastEventId' && key !== 'showsNotifications')
      .map(([key, field]) => {
        const { core, required, nullable } = unwrap(field);
        const d = def(core);
        const name = kebab(key);
        const flag = `--${name}`;
        let option: Option;
        let parse: (raw: unknown) => unknown = (raw) => raw;
        switch (d.type) {
          case 'string':
            option = new Option(`${flag} <text>`);
            break;
          case 'number':
            option = new Option(`${flag} <number>`);
            parse = (raw) => {
              const n = Number(raw);
              if (!Number.isFinite(n)) throw new Error(`${flag} needs a number, not "${String(raw)}".`);
              return n;
            };
            break;
          case 'boolean':
            option = new Option(flag);
            break;
          case 'enum':
            option = new Option(`${flag} <value>`).choices(Object.values(d.entries ?? {}));
            break;
          case 'array': {
            const element = d.element ? def(unwrap(d.element).core) : undefined;
            if (element && (element.type === 'string' || element.type === 'enum')) {
              option = new Option(`${flag} <values...>`);
              if (element.type === 'enum') option.choices(Object.values(element.entries ?? {}));
            } else {
              option = new Option(`${flag} <json>`, 'a JSON array');
              parse = parseJsonValue(flag);
            }
            break;
          }
          case 'unknown':
          case 'any':
            option = new Option(`${flag} <value>`, 'JSON or text');
            parse = jsonOrText;
            break;
          default:
            option = new Option(`${flag} <json>`, 'JSON');
            parse = parseJsonValue(flag);
        }
        // A field's own description (zod's describe) says what the value means.
        const about =
          (field as { description?: string }).description ?? (core as { description?: string }).description;
        if (about && !option.description) option.description = about;
        if (d.type === 'boolean') {
          // A yes-or-no field takes --<name> or --no-<name>, so false can be sent too. A required
          // one isn't mandatory to the parser: the engine says so when neither is given.
          if (required) option.description = `required: ${flag} or --no-${name}`;
          return {
            key,
            flag,
            option,
            parse,
            none: new Option(`--no-${name}`, `sets ${name.replace(/-/g, ' ')} to false`),
          };
        }
        if (required) option.makeOptionMandatory();
        if (!nullable) return { key, flag, option, parse };
        // Commander sets the field to false for --no-<name>: that sends null.
        const typed = parse;
        return {
          key,
          flag,
          option,
          parse: (raw: unknown) => (raw === false ? null : typed(raw)),
          none: new Option(`--no-${name}`, `sets ${name.replace(/-/g, ' ')} to none`),
        };
      })
  );
}

/** Builds the procedure input from parsed options. `--input <json>` supplies anything else. */
export function inputFrom(
  fields: FieldOption[],
  opts: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const parsed = typeof opts.input === 'string' ? parseJsonValue('--input')(opts.input) : {};
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new Error('--input takes a JSON object, like {"spaceId":"spc_…"}.');
  const base = parsed as Record<string, unknown>;
  const input: Record<string, unknown> = { ...base };
  for (const field of fields) {
    const camel = field.option.attributeName();
    if (opts[camel] !== undefined) input[field.key] = field.parse(opts[camel]);
  }
  return fields.length || typeof opts.input === 'string' ? input : undefined;
}
