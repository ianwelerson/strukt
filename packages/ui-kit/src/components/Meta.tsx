import { clsx } from 'clsx';
import { Children, type HTMLAttributes, type ReactNode } from 'react';
import styles from './Meta.module.css';

export interface MetaProps extends HTMLAttributes<HTMLSpanElement> {
  /** The facts, one child each. Empty ones (null, false, '') are left out. */
  children?: ReactNode;
  /** Keep the row on one line and cut the last fact short with an ellipsis. */
  truncate?: boolean;
}

/**
 * A row of small facts ("web", "main", "3 spaces"), spaced apart by layout instead of joined with
 * a separator character. Use it for every meta line so no separator ends up in the copy.
 */
export function Meta({ children, truncate, className, ...rest }: MetaProps) {
  const items = Children.toArray(children).filter((c) => c !== '');
  return (
    <span className={clsx(styles.meta, truncate && styles.truncate, className)} {...rest}>
      {items.map((c, i) => (
        <span key={i} className={styles.item}>
          {c}
        </span>
      ))}
    </span>
  );
}
