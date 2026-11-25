import { clsx } from 'clsx';
import type { ReactNode } from 'react';
import styles from './TopBar.module.css';

export interface TopBarProps {
  /** The page or space title, 15 px. */
  title: ReactNode;
  /** A short line after the title. It is the first thing to go when the bar is short. */
  sub?: ReactNode;
  /** Before the title: a project avatar, or Back. */
  lead?: ReactNode;
  /** After the title: the state pill, the priority flag. */
  after?: ReactNode;
  /** The view switch, centered on the content. */
  center?: ReactNode;
  /** Actions on the right: toggles, then the primary last. */
  actions?: ReactNode;
  /** The title's full text for its tooltip, when it is cut. */
  titleText?: string;
  className?: string;
}

/**
 * Window v3's one 48 px bar per screen (ADR 0069): the title on the left, the view switch centered
 * on the content, actions on the right. It is the window's drag area, and F6 stops on it.
 */
export function TopBar({ title, sub, lead, after, center, actions, titleText, className }: TopBarProps) {
  return (
    <header
      className={clsx(styles.bar, !center && styles.noCenter, className)}
      data-area="bar"
      data-testid="topbar"
    >
      <div className={styles.grid}>
        <div className={styles.l}>
          {lead}
          <h1 className={styles.title} title={titleText}>
            {title}
          </h1>
          {after}
          {sub ? <p className={styles.sub}>{sub}</p> : null}
        </div>
        {center ? <div className={styles.c}>{center}</div> : null}
        <div className={styles.r}>{actions}</div>
      </div>
    </header>
  );
}

/** The id of the region a screen's view switch shows: the content under the bar. */
export const CONTENT_ID = 'view-content';

/** A thin divider between toggles and actions in the bar. */
export const BarSep = () => <span className={styles.sep} aria-hidden="true" />;
