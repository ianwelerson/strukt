/**
 * Custom headers or variables as a table of keys and values: one row each, a Secret switch that
 * keeps the value in the Keychain, a remove button, and an empty row at the end that becomes a
 * new row when you type in it. A key with no name or a key used twice is flagged on its row.
 * Adding an MCP server and an API source use it.
 */
import { Button, Input, Toggle } from '@strukt/ui-kit';
import { X } from 'lucide-react';
import { rowProblems, type KeyValueRow } from './connectFields';
import f from './mcp.module.css';

export function KeyValueTable({
  label,
  rows,
  onChange,
  keyPlaceholder,
  caseless = true,
}: {
  /** What a row is, for screen readers: "header", "variable", "query parameter". */
  label: string;
  rows: KeyValueRow[];
  onChange: (rows: KeyValueRow[]) => void;
  keyPlaceholder: string;
  /** Keys are the same whatever their case (headers). Default true. */
  caseless?: boolean;
}) {
  const problems = rowProblems(rows, caseless);
  const set = (i: number, change: Partial<KeyValueRow>) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...change } : r)));
  // The empty row at the end: typing in it adds a row.
  const all: KeyValueRow[] = [...rows, { name: '', value: '', secret: false }];
  return (
    <div className={f.kvt} role="group" aria-label={`${label}s`}>
      <div className={f.kvtHead} aria-hidden="true">
        <span>Key</span>
        <span>Value</span>
        <span>Secret</span>
        <span />
      </div>
      {all.map((r, i) => {
        const extra = i === rows.length;
        const n = i + 1;
        const update = (change: Partial<KeyValueRow>) =>
          extra ? onChange([...rows, { ...r, ...change }]) : set(i, change);
        const problem = extra ? null : problems[i];
        return (
          <div key={i} className={f.kvtRow}>
            <Input
              aria-label={`${label} ${n} key`}
              aria-invalid={problem ? true : undefined}
              placeholder={extra ? keyPlaceholder : 'Key'}
              spellCheck={false}
              value={r.name}
              onChange={(e) => update({ name: e.target.value })}
            />
            <Input
              aria-label={`${label} ${n} value`}
              type={r.secret ? 'password' : 'text'}
              autoComplete="off"
              spellCheck={false}
              placeholder={r.saved ? 'Saved in your Keychain' : r.secret ? 'Kept in your Keychain' : 'Value'}
              value={r.value}
              onChange={(e) => update({ value: e.target.value })}
            />
            <Toggle
              aria-label={`${label} ${n} is secret`}
              checked={r.secret}
              disabled={extra && !r.name}
              onChange={(secret) => update({ secret })}
            />
            {extra ? (
              <span />
            ) : (
              <Button
                size="sm"
                variant="ghost"
                icon={<X size={14} />}
                aria-label={`Remove ${r.name.trim() || `${label} ${n}`}`}
                onClick={() => onChange(rows.filter((_, j) => j !== i))}
              />
            )}
            {problem ? (
              <p className={f.kvtProblem} role="alert">
                {problem}
              </p>
            ) : r.note ? (
              <p className={f.kvtNote}>{r.note}</p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** The rows that count: named ones. */
export const namedRows = (rows: readonly KeyValueRow[]) => rows.filter((r) => r.name.trim());

/** No row has a problem. */
export const rowsOk = (rows: readonly KeyValueRow[], caseless = true) =>
  rowProblems(rows, caseless).every((p) => p === null);
