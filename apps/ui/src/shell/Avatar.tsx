import { luminance } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import type { CSSProperties } from 'react';
import type { Project, SpaceStatus } from '../data/sample';
import styles from './Shell.module.css';

/**
 * A project's initials in dark ink or light by its color's own luminance (white and dark ink tie
 * at about 0.18), so its letters reach AA on any project color in every theme.
 */
export function avatarInk(color: string): string {
  try {
    return luminance(color) > 0.18 ? 'var(--fill-ink)' : 'var(--on-accent)';
  } catch {
    // Not a hex color: the theme's own text.
    return 'var(--fg-hi)';
  }
}

/** The status a project shows on its avatar in the rail: the most urgent of its spaces. */
export function projectStatus(statuses: SpaceStatus[]): SpaceStatus | null {
  if (statuses.some((s) => s === 'needs' || s === 'blocked')) return 'needs';
  if (statuses.some((s) => s === 'working' || s === 'setup')) return 'working';
  if (statuses.includes('review')) return 'review';
  return statuses.some((s) => s !== 'done') ? 'idle' : null;
}

/** A space's status as a small dot; "working" pulses, "needs you" is a ring. */
export const StatusDot = ({ status, className }: { status: SpaceStatus; className?: string }) => (
  <span className={clsx(styles.dot, styles[`d-${status}`], className)} aria-hidden="true" />
);

/**
 * A project's icon: its favicon, or the repo's initial on its color. One app of a monorepo gets
 * a small badge with the app's initial, and the rail adds the project's status in the corner.
 */
export const ProjectAvatar = ({
  project,
  status,
  size = 24,
}: {
  project: Pick<Project, 'letter' | 'color' | 'iconUrl' | 'badge'>;
  status?: SpaceStatus | null;
  size?: 18 | 20 | 24 | 28 | 32;
}) => (
  <span
    className={clsx(styles.avatar, styles[`av${size}`], project.iconUrl && styles.avatarImg)}
    style={{ '--avatar': project.color, '--avatar-ink': avatarInk(project.color) } as CSSProperties}
    aria-hidden="true"
  >
    {project.iconUrl ? <img src={project.iconUrl} alt="" /> : project.letter}
    {project.badge && size > 18 ? <span className={styles.avBadge}>{project.badge}</span> : null}
    {status ? <span className={clsx(styles.avStatus, styles[`d-${status}`])} /> : null}
  </span>
);
