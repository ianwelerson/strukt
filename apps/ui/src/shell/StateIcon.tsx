import { clsx } from 'clsx';
import {
  Archive,
  BadgeCheck,
  CircleDashed,
  Clock3,
  GitMerge,
  GitPullRequest,
  GitPullRequestArrow,
  GitPullRequestClosed,
  GitPullRequestDraft,
  KeyRound,
  LoaderCircle,
  MessageCircleQuestion,
  Pause,
  TriangleAlert,
  WifiOff,
  type LucideIcon,
  ShieldAlert,
} from 'lucide-react';
import { STATE_WORD, type SpaceState } from '../data/spaceState';
import styles from './Shell.module.css';

/**
 * One icon per space state (Window v3): the shape tells states apart without color. Working and
 * Setting up turn; with reduced motion they stand still.
 */
export const STATE_ICON: Record<SpaceState, LucideIcon> = {
  needs: MessageCircleQuestion,
  idle: MessageCircleQuestion,
  working: LoaderCircle,
  setup: CircleDashed,
  memory: Pause,
  paused: Pause,
  usage: Clock3,
  signin: KeyRound,
  offline: WifiOff,
  failed: TriangleAlert,
  check: ShieldAlert,
  draft: GitPullRequestDraft,
  pr: GitPullRequest,
  approved: BadgeCheck,
  changes: GitPullRequestArrow,
  closed: GitPullRequestClosed,
  merged: GitMerge,
  archived: Archive,
};

/** A space's state as its icon, labeled with the state's word. */
export function StateIcon({
  state,
  label = true,
  className,
}: {
  state: SpaceState;
  /** Off where the words sit beside it already, or other words than the state's. */
  label?: boolean | string;
  className?: string;
}) {
  const Icon = STATE_ICON[state];
  const turns = state === 'working' || state === 'setup';
  return (
    <Icon
      className={clsx(styles.stateIcon, turns && styles.turns, className)}
      data-state={state}
      role={label ? 'img' : undefined}
      aria-label={typeof label === 'string' ? label : label ? STATE_WORD[state] : undefined}
      aria-hidden={label ? undefined : true}
    />
  );
}
