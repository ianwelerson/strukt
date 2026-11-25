/** Boot milestones a frame reports to its host, in ms since the frame's navigation started. */
export type FrameMilestone = 'script' | 'initialized' | 'restored' | 'eventually' | 'shown' | 'error';

export interface FrameEvent {
  type: 'strukt-editor';
  spaceId: string;
  milestone: FrameMilestone;
  /** ms since navigation start in this frame. */
  at: number;
  /**
   * Wall-clock time (`Date.now()`), comparable across processes. Not `performance.timeOrigin +
   * performance.now()`: that drifts from the wall clock as a process ages.
   */
  wall: number;
  detail?: string;
}

export function frameEvent(spaceId: string, milestone: FrameMilestone, detail?: string): FrameEvent {
  return {
    type: 'strukt-editor',
    spaceId,
    milestone,
    at: Math.round(performance.now()),
    wall: Date.now(),
    ...(detail ? { detail } : {}),
  };
}

/**
 * Sends a milestone to the host: to the parent page when hosted in an iframe, and to the
 * console, which a WebContentsView host reads.
 */
export function report(event: FrameEvent): void {
  if (window.parent !== window) window.parent.postMessage(event, '*');
  console.info(`[strukt-editor] ${JSON.stringify(event)}`);
}
