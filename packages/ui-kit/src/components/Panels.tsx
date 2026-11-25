/**
 * The calm page's building blocks: a Panel (a rounded sheet with a header, a body, rows and a
 * foot), PanelRow (one item in a panel's list) and Vital (one small number in the row of vitals
 * at the top of Home and Activity).
 */
import { clsx } from 'clsx';
import type { HTMLAttributes, ReactNode } from 'react';
import styles from './Panels.module.css';

export interface PanelProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  /** The panel's heading. Leave it out for a panel whose header is a custom row (`head`). */
  title?: ReactNode;
  /** A quiet count after the title. */
  count?: ReactNode;
  /** What sits at the header's right: a sort, a legend, a small button. */
  right?: ReactNode;
  /** A whole custom header row (segmented tabs, an icon and a title) in place of `title`. */
  head?: ReactNode;
  /** A line under the content: a link and a quiet note. */
  foot?: ReactNode;
  /** Rows go edge to edge under the header (PanelRow); otherwise the body is padded. */
  rows?: boolean;
  /** Takes the room left in its column. */
  fill?: boolean;
  bodyClassName?: string;
}

export function Panel({
  title,
  count,
  right,
  head,
  foot,
  rows,
  fill,
  className,
  bodyClassName,
  children,
  ...rest
}: PanelProps) {
  return (
    <section className={clsx(styles.panel, fill && styles.fill, className)} {...rest}>
      {head || title || right ? (
        <div className={styles.head}>
          {head ?? (
            <>
              <h2>{title}</h2>
              {count !== undefined && count !== null ? <span className={styles.n}>{count}</span> : null}
            </>
          )}
          {right ? <span className={styles.right}>{right}</span> : null}
        </div>
      ) : null}
      <div className={clsx(rows ? styles.rows : styles.body, bodyClassName)}>{children}</div>
      {foot ? <div className={styles.foot}>{foot}</div> : null}
    </section>
  );
}

/** One item in a panel's list: lines between rows, the item's lead, text and actions in one line. */
export function PanelRow({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={clsx(styles.row, className)} {...rest} />;
}

/** A row's text: a title over a quiet line, both cut short with an ellipsis. */
export function RowText({ title, meta }: { title: ReactNode; meta?: ReactNode }) {
  return (
    <div className={styles.text}>
      <div className={styles.title}>{title}</div>
      {meta ? <div className={styles.meta}>{meta}</div> : null}
    </div>
  );
}

/** A number in a queue (1, 2…): Up next's order. */
export const QueueNumber = ({ n }: { n: number }) => <span className={styles.qn}>{n}</span>;

export interface VitalProps {
  /** The number in bold: "3", "52% free", "$33.44". */
  value: ReactNode;
  /** What it counts, quiet, under the number. */
  label: ReactNode;
  /** A dot or icon before, or a small meter after. */
  lead?: ReactNode;
  trail?: ReactNode;
  onClick?: () => void;
  title?: string;
}

/** One vital: a small tile with a number and what it counts. */
export function Vital({ value, label, lead, trail, onClick, title }: VitalProps) {
  const inner = (
    <>
      {lead}
      <span className={styles.vcol}>
        <span className={styles.vv}>{value}</span>
        <span className={styles.vk}>{label}</span>
      </span>
      {trail}
    </>
  );
  return onClick ? (
    <button
      type="button"
      className={clsx(styles.vital, styles.vbtn)}
      onClick={onClick}
      title={title}
      role="listitem"
    >
      {inner}
    </button>
  ) : (
    <div className={styles.vital} role="listitem" title={title}>
      {inner}
    </div>
  );
}

/** The row of vitals at the top of a page. */
export function Vitals({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.vitalsBox}>
      <div className={styles.vitals} role="list" aria-label={label}>
        {children}
      </div>
    </div>
  );
}
