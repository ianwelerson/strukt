import { clsx } from 'clsx';
import { forwardRef, type InputHTMLAttributes, type ReactNode } from 'react';
import styles from './Integrations.module.css';

export interface SearchFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  /** What the search uses, in mono on the right (`npx skills find`). */
  hint?: ReactNode;
  /** Labels the field for screen readers. */
  label: string;
}

/** The big search box of Skills and Discover: a lens, the input and a mono hint. */
export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField(
  { hint, label, className, ...rest },
  ref,
) {
  return (
    <label className={clsx(styles.search, className)}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <input ref={ref} type="search" aria-label={label} {...rest} />
      {hint ? <span className={styles.hint}>{hint}</span> : null}
    </label>
  );
});

/**
 * A built-in provider's status from the services list ("Ready", "Works, not tested"), or
 * Community for one mapped from an MCP server. `label` comes from `SERVICE_STATUS_LABELS`, so the
 * app says what the website says. `tested` colors it as checked on every release.
 */
export const ProviderBadge = ({ tested, label }: { tested: boolean; label?: string }) => (
  <span className={clsx(styles.badge, tested ? styles.tested : label ? styles.plain : styles.community)}>
    {label ?? (tested ? 'Ready' : 'Community')}
  </span>
);

/** How much of a kind an MCP server covers: "Fit ▬▬▬▬▭ 4 of 5 actions". */
export function FitBar({ found, total, label }: { found: number; total: number; label: string }) {
  const pct = total ? Math.round((found / total) * 100) : 0;
  return (
    <div className={styles.fit}>
      <span>Fit</span>
      <span
        className={styles.bar}
        role="meter"
        aria-label="Fit"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={found}
      >
        <b style={{ width: `${pct}%` }} />
      </span>
      <span>{label}</span>
    </div>
  );
}
