import { linkHost, safeLink, type SourceFix, type StatusTone } from '@strukt/shared/browser';
import { clsx } from 'clsx';
import { ExternalLink } from 'lucide-react';
import { createContext, useContext, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { statusLabel } from './format';
import styles from './Dashboard.module.css';

/**
 * How links leave the dashboard. The app passes its external-link handler (the same checks
 * every external link gets, then the default browser); without one, links open in a new
 * window with no referrer. Either way only http(s) URLs ever become links.
 */
export type OpenLink = (url: string) => void;
export const DashboardLinkContext = createContext<OpenLink | undefined>(undefined);

/**
 * How a widget's fix runs: the app turns each fix into its action (Refresh, Open Connections,
 * Review the calls…). Without one, a widget names its fix as text.
 */
export type RunFix = (fix: SourceFix) => void;
export const DashboardFixContext = createContext<RunFix | undefined>(undefined);

export interface ItemLinkProps {
  href: unknown;
  /** What opening does, in plain words: "Open this deployment". */
  tip?: string;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
  /** Accessible name when the content has no text (timeline marks). */
  label?: string;
}

/** An anchor when `href` is a safe http(s) URL, a plain `div` otherwise. */
export function ItemLink({
  href,
  tip = 'Open in your browser',
  className,
  style,
  children,
  label,
}: ItemLinkProps) {
  const open = useContext(DashboardLinkContext);
  const url = safeLink(href);
  if (!url)
    return (
      <div className={className} style={style} title={label} aria-label={label}>
        {children}
      </div>
    );
  const onClick = (e: MouseEvent) => {
    if (!open) return;
    e.preventDefault();
    open(url);
  };
  const title = `${tip} (${linkHost(url)})`;
  return (
    <a
      className={clsx(className, styles.lk)}
      style={style}
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={label ? `${label}. ${title}` : title}
      aria-label={label ? `${label}. ${title}` : undefined}
      onClick={onClick}
      data-ext=""
    >
      {children}
    </a>
  );
}

/** The open icon a linked row shows on hover. */
export const OpenIcon = ({ shown }: { shown: boolean }) => (
  <span className={styles.oi} aria-hidden="true">
    {shown ? <ExternalLink /> : null}
  </span>
);

/** A state as a dot and a word, never color alone. */
export function StatusPill({ tone, value }: { tone: StatusTone; value: unknown }) {
  return (
    <span className={styles.pill} data-tone={tone}>
      <i aria-hidden="true" />
      {statusLabel(value)}
    </span>
  );
}

/** Series keep their color by position in the spec, never by rank in the data. */
export const seriesClass = (index: number) => [styles.s1, styles.s2, styles.s3, styles.s4][index % 4]!;

export function Legend({ items }: { items: readonly string[] }) {
  return (
    <div className={styles.legend}>
      {items.map((name, i) => (
        <span key={`${i}-${name}`} className={seriesClass(i)}>
          <i aria-hidden="true" />
          {name}
        </span>
      ))}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className={styles.empty}>{children}</div>;
}
