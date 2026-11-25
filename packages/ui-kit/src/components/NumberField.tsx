import { clsx } from 'clsx';
import { Minus, Plus } from 'lucide-react';
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import styles from './NumberField.module.css';

export interface NumberFieldProps {
  /** The saved value. Empty (undefined or null) shows the placeholder. */
  value: number | undefined | null;
  /** A new value, from − and +, the arrow keys, or what you typed once you leave the field. */
  onChange: (value: number) => void;
  /** The field was left empty. Without it, an empty field goes back to its value. */
  onClear?: () => void;
  /** Accessible name. The buttons read "Decrease …" and "Increase …". */
  label: string;
  min?: number;
  max?: number;
  step?: number;
  /** Shown after the number, inside the field: "%", "min", "MB". */
  unit?: ReactNode;
  placeholder?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}

const decimals = (n: number) => (String(n).split('.')[1] ?? '').length;
const shown = (n: number | undefined | null) => (n === undefined || n === null ? '' : String(n));

/**
 * A number with − and + on either side, still typeable. Arrow keys step (Shift for ten steps),
 * Enter saves what you typed and Escape puts the value back. Values stay within min and max.
 */
export function NumberField({
  value,
  onChange,
  onClear,
  label,
  min = Number.NEGATIVE_INFINITY,
  max = Number.POSITIVE_INFINITY,
  step = 1,
  unit,
  placeholder,
  id,
  disabled,
  className,
  ...aria
}: NumberFieldProps) {
  const [text, setText] = useState(shown(value));
  // Keep what you typed ("1." on the way to "1.5") while it means the same number.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (!(text.trim() !== '' && Number(text) === value)) setText(shown(value));
  }
  const places = Math.max(decimals(step), Number.isFinite(min) ? decimals(min) : 0);
  // Steps snap to the step's decimals (0.1 + 0.2 is 0.3), typed numbers keep theirs.
  const set = (n: number, snap = false) => {
    const next = Math.min(max, Math.max(min, snap ? Number(n.toFixed(places)) : n));
    setText(String(next));
    if (next !== value) onChange(next);
  };
  const base = () => {
    const typed = Number(text);
    if (text.trim() !== '' && Number.isFinite(typed)) return typed;
    if (typeof value === 'number') return value;
    const hint = Number(placeholder);
    if (placeholder && Number.isFinite(hint)) return hint;
    return Number.isFinite(min) ? min : 0;
  };
  const by = (steps: number) => set(base() + steps * step, true);
  const commit = () => {
    const t = text.trim();
    if (t === '') {
      if (onClear) onClear();
      else setText(shown(value));
      return;
    }
    const n = Number(t.replace(',', '.'));
    if (Number.isFinite(n)) set(n);
    else setText(shown(value));
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      by((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1));
    } else if (e.key === 'Enter') commit();
    else if (e.key === 'Escape' && text !== shown(value)) {
      e.stopPropagation();
      setText(shown(value));
    }
  };
  const current = typeof value === 'number' ? value : null;
  return (
    <span className={clsx(styles.field, disabled && styles.off, className)}>
      <button
        type="button"
        className={styles.btn}
        aria-label={`Decrease ${label}`}
        disabled={disabled || (current !== null && current <= min)}
        onClick={() => by(-1)}
        tabIndex={-1}
      >
        <Minus aria-hidden="true" />
      </button>
      <span className={styles.box}>
        <input
          id={id}
          className={styles.input}
          role="spinbutton"
          inputMode={places > 0 || min < 0 ? 'decimal' : 'numeric'}
          autoComplete="off"
          aria-label={label}
          aria-valuenow={current ?? undefined}
          aria-valuemin={Number.isFinite(min) ? min : undefined}
          aria-valuemax={Number.isFinite(max) ? max : undefined}
          size={Math.max(
            3,
            text.length,
            placeholder?.length ?? 0,
            Number.isFinite(max) ? String(max).length : 0,
          )}
          value={text}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={onKey}
          {...aria}
        />
        {unit ? <span className={styles.unit}>{unit}</span> : null}
      </span>
      <button
        type="button"
        className={styles.btn}
        aria-label={`Increase ${label}`}
        disabled={disabled || (current !== null && current >= max)}
        onClick={() => by(1)}
        tabIndex={-1}
      >
        <Plus aria-hidden="true" />
      </button>
    </span>
  );
}
