/**
 * A form generated from a widget's props JSON Schema (the widget catalog's): text, choices,
 * numbers, switches, lists of rows and nested groups. Maps of values fall back to a small
 * JSON box. It edits a plain object; the caller checks the result against the spec.
 */
import { Button, Input, NumberField, Select, Textarea } from '@strukt/ui-kit';
import { Plus, X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import styles from './Dashboards.module.css';
import { PromptField } from '../../ai/PromptField';

export interface JsonSchema {
  type?: string;
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  default?: unknown;
  description?: string;
  additionalProperties?: JsonSchema | boolean;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
}
type Obj = Record<string, unknown>;

/** Field names in the spec are code-like: `yFormat` → "Y format", `maxField` → "Max field". */
export function humanize(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A string prop that names a field of the rows (the spec's field pattern). */
export const isFieldProp = (s: JsonSchema | undefined) =>
  s?.type === 'string' && typeof s.pattern === 'string' && s.pattern.startsWith('^[A-Za-z_]');

export interface SchemaFormProps {
  schema: JsonSchema;
  value: Obj;
  onChange: (value: Obj, key: string) => void;
  /** Problems by path ("label", "series.0.field"). */
  errors?: Record<string, string>;
  /** Keys to leave out (shown elsewhere). */
  skip?: string[];
  path?: string;
}

export function SchemaForm({ schema, value, onChange, errors = {}, skip = [], path = '' }: SchemaFormProps) {
  const props = Object.entries(schema.properties ?? {}).filter(([k]) => !skip.includes(k));
  const required = new Set(schema.required ?? []);
  return (
    <div className={styles.sform}>
      {props.map(([key, s]) => {
        const p = path ? `${path}.${key}` : key;
        const set = (v: unknown) => {
          const next = { ...value };
          if (v === undefined) delete next[key];
          else next[key] = v;
          onChange(next, p);
        };
        return (
          <PropField
            key={key}
            name={key}
            schema={s}
            value={value[key]}
            required={required.has(key)}
            onChange={set}
            errors={errors}
            path={p}
          />
        );
      })}
    </div>
  );
}

function FieldFrame({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className={styles.if} data-invalid={error ? '' : undefined}>
      <label htmlFor={id}>{label}</label>
      {children}
      {error ? (
        <span className={styles.ferr} role="alert">
          {error}
        </span>
      ) : hint ? (
        <span className={styles.fhint}>{hint}</span>
      ) : null}
    </div>
  );
}

/** Errors under this path that no field below shows (on the array or group itself). */
const errorAt = (errors: Record<string, string>, path: string) => errors[path];

function PropField({
  name,
  schema,
  value,
  required,
  onChange,
  errors,
  path,
}: {
  name: string;
  schema: JsonSchema;
  value: unknown;
  required: boolean;
  onChange: (v: unknown) => void;
  errors: Record<string, string>;
  path: string;
}) {
  const id = useId();
  const label = humanize(name);
  const error = errorAt(errors, path);
  // Rows of a list repeat their fields; their long hints show once, on the list.
  const hint = path.includes('.') ? undefined : schema.description;

  if (schema.enum) {
    const current = value ?? schema.default;
    return (
      <FieldFrame id={id} label={label} hint={hint} error={error}>
        <Select
          id={id}
          label={label}
          value={current === undefined ? '' : String(current)}
          onChange={(v) => onChange(v === '' ? undefined : v)}
          options={[
            ...(required || schema.default !== undefined ? [] : [{ value: '', label: 'Not set' }]),
            ...schema.enum.map((o) => ({ value: String(o), label: String(o) })),
          ]}
        />
      </FieldFrame>
    );
  }
  if (schema.type === 'boolean') {
    const checked = (value ?? schema.default ?? false) === true;
    return (
      <div className={styles.check}>
        <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <label htmlFor={id}>{label}</label>
        {hint ? <span className={styles.fhint}>{hint}</span> : null}
      </div>
    );
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    return (
      <FieldFrame id={id} label={label} hint={hint} error={error}>
        <NumberField
          id={id}
          label={label}
          value={typeof value === 'number' ? value : undefined}
          {...(schema.minimum !== undefined ? { min: schema.minimum } : {})}
          {...(schema.maximum !== undefined ? { max: schema.maximum } : {})}
          placeholder={schema.default === undefined ? '' : String(schema.default)}
          onChange={onChange}
          onClear={() => onChange(undefined)}
        />
      </FieldFrame>
    );
  }
  if (schema.type === 'string') {
    const multiline = name === 'markdown';
    return (
      <FieldFrame id={id} label={label} hint={hint} error={error}>
        {multiline ? (
          <PromptField
            id={id}
            aria-label={label}
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
          />
        ) : (
          <Input
            id={id}
            className={isFieldProp(schema) ? styles.mono : undefined}
            value={typeof value === 'string' ? value : ''}
            placeholder={typeof schema.default === 'string' ? schema.default : ''}
            aria-invalid={error ? true : undefined}
            onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
          />
        )}
      </FieldFrame>
    );
  }
  if (schema.type === 'array' && schema.items?.type === 'object' && schema.items.properties) {
    const rows = Array.isArray(value) ? (value as Obj[]) : [];
    const max = schema.maxItems ?? 20;
    return (
      <fieldset className={styles.group}>
        <legend>{label}</legend>
        {hint ? <span className={styles.fhint}>{hint}</span> : null}
        {rows.map((row, i) => (
          <div key={i} className={styles.row}>
            <SchemaForm
              schema={schema.items!}
              value={row}
              errors={errors}
              path={`${path}.${i}`}
              onChange={(next) => onChange(rows.map((r, j) => (j === i ? next : r)))}
            />
            <Button
              size="sm"
              variant="ghost"
              icon={<X size={13} />}
              aria-label={`Remove ${label.toLowerCase()} ${i + 1}`}
              disabled={rows.length <= (schema.minItems ?? 0)}
              onClick={() => {
                const next = rows.filter((_, j) => j !== i);
                onChange(next.length ? next : required ? next : undefined);
              }}
            />
          </div>
        ))}
        {error ? (
          <span className={styles.ferr} role="alert">
            {error}
          </span>
        ) : null}
        {rows.length < max ? (
          <Button size="sm" variant="ghost" icon={<Plus size={13} />} onClick={() => onChange([...rows, {}])}>
            Add {label.toLowerCase().replace(/s$/, '')}
          </Button>
        ) : null}
      </fieldset>
    );
  }
  if (schema.type === 'object' && schema.properties) {
    const obj = value && typeof value === 'object' ? (value as Obj) : undefined;
    return (
      <fieldset className={styles.group}>
        <legend>{label}</legend>
        {hint ? <span className={styles.fhint}>{hint}</span> : null}
        {obj ? (
          <>
            <SchemaForm
              schema={schema}
              value={obj}
              errors={errors}
              path={path}
              onChange={(next) => onChange(next)}
            />
            {required ? null : (
              <Button size="sm" variant="ghost" onClick={() => onChange(undefined)}>
                Don’t use {label.toLowerCase()}
              </Button>
            )}
          </>
        ) : (
          <Button size="sm" variant="ghost" icon={<Plus size={13} />} onClick={() => onChange({})}>
            Use {label.toLowerCase()}
          </Button>
        )}
        {error ? (
          <span className={styles.ferr} role="alert">
            {error}
          </span>
        ) : null}
      </fieldset>
    );
  }
  return <JsonField id={id} label={label} hint={hint} error={error} value={value} onChange={onChange} />;
}

/** A value with no form of its own (a map of states to tones), as JSON. */
export function JsonField({
  id,
  label,
  hint,
  error,
  value,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const show = (v: unknown) => (v === undefined ? '' : JSON.stringify(v, null, 2));
  const [text, setText] = useState(show(value));
  const [bad, setBad] = useState<string | null>(null);
  // Only when the value changed from elsewhere (undo, the JSON view), not from this box.
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    let same: boolean;
    try {
      same = JSON.stringify(JSON.parse(text)) === JSON.stringify(value);
    } catch {
      same = value === undefined;
    }
    if (!same) setText(show(value));
  }
  return (
    <FieldFrame id={id} label={label} hint={hint} error={bad ?? error}>
      <Textarea
        id={id}
        rows={4}
        className={styles.mono}
        value={text}
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value);
          if (!e.target.value.trim()) {
            setBad(null);
            return onChange(undefined);
          }
          try {
            const v: unknown = JSON.parse(e.target.value);
            setBad(null);
            onChange(v);
          } catch {
            setBad('This is not valid JSON yet.');
          }
        }}
      />
    </FieldFrame>
  );
}
