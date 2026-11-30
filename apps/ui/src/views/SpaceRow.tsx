import { PhaseTicks } from '@strukt/ui-kit';
import { useCallback, type ReactNode } from 'react';
import type { Space } from '../data/sample';
import { TRACK_STEPS, trackLabel, trackOf, trackStep } from '../data/track';
import { ago } from './SpaceOverview';
import v from './Views.module.css';
import { useRowSlot } from './rowSlot';

/** The row's time: when it started, failed or finished, in the app's short form. */
function since(space: Space, archived: boolean): string | null {
  const at = space.engine?.createdAt;
  if (!at) return null;
  if (archived) return `Archived, started ${ago(at)}`;
  if (space.status === 'blocked') return `Started ${ago(at)}`;
  return `Started ${ago(at)}`;
}

/** Where the space is on its five steps, in words: the step's name, then "Step 4 of 5". */
export function stepWords(space: Pick<Space, 'status' | 'engine'>): { now: string; of: string | null } {
  if (space.status === 'blocked')
    return { now: space.engine?.sealedReview ? 'Check the branch' : 'Setup failed', of: null };
  if (space.status === 'setup') return { now: 'Setting up', of: null };
  if (space.status === 'done') return { now: `All ${TRACK_STEPS.length} steps done`, of: null };
  const at = Math.min(trackStep(space), TRACK_STEPS.length - 1);
  return { now: TRACK_STEPS[at]!, of: `Step ${at + 1} of ${TRACK_STEPS.length}` };
}

/**
 * Window v3's 36 px row under a space's bar, the same in Overview, AI and Editor: the step track,
 * the current step, the ticket and the time. Controls for one view only sit at its right end.
 * The branch lives in the status bar, not here.
 */
export function SpaceRow({
  space,
  live,
  archived,
  onTicket,
  children,
}: {
  space: Space;
  live: boolean;
  archived: boolean;
  onTicket: () => void;
  /** View-only controls, at the row's right end. */
  children?: ReactNode;
}) {
  const id = space.id;
  // Stable, so the AI view's controls aren't moved out and back on every render.
  const slotRef = useCallback((el: HTMLElement | null) => useRowSlot.getState().set(id, el), [id]);
  const shown = archived ? { ...space, status: 'done' as const } : space;
  const { now, of } = stepWords(shown);
  const time = since(space, archived);
  return (
    <div className={v.srow2} data-area="row" data-testid="space-row">
      <PhaseTicks steps={trackOf(shown)} label={trackLabel(shown)} />
      {/* Red for a failed setup only: a branch waiting for your check is not a failure. */}
      <span className={space.status === 'blocked' && !space.engine?.sealedReview ? v.srowBad : v.srowNow}>
        {now}
      </span>
      {of ? <span>{of}</span> : null}
      {space.ticket ? (
        <span className={v.ticketKey}>{space.ticket}</span>
      ) : live && !archived ? (
        <button type="button" className={v.linkBtn} onClick={onTicket}>
          Link ticket
        </button>
      ) : null}
      {time ? <span className={v.srowTime}>{time}</span> : null}
      <span className={v.grow} />
      {/* View-only controls (AI's chapter controls) land here. */}
      <span ref={slotRef} className={v.srowEnd} />
      {children}
    </div>
  );
}
