import type { TickState } from '@strukt/ui-kit';
import { STATUS_LABEL, type Space } from './sample';

/** The five steps a space's small track draws: plan, build, checks, review and the PR. */
export const TRACK_STEPS = ['Plan', 'Build', 'Checks', 'Review', 'PR'] as const;

/** Where each workflow step kind sits on the five-step track. */
const STEP_OF_PHASE: Record<string, number> = {
  plan: 0,
  implement: 1,
  build: 1,
  verify: 2,
  checks: 2,
  review: 3,
  'draft pr': 4,
  draft_pr: 4,
  'wrap-up': 4,
  handoff: 4,
};

/** The step a space is on: from its workflow phase when the engine says, else from its status. */
export function trackStep(space: Pick<Space, 'status' | 'engine'>): number {
  const phase = space.engine?.phase?.trim().toLowerCase();
  // A space with a PR is at its PR step, whatever its turn: the same thing Where it stands says.
  if (space.engine?.pr) return 4;
  if (phase && phase in STEP_OF_PHASE) return STEP_OF_PHASE[phase]!;
  if (space.status === 'review') return 4;
  if (space.status === 'done') return 5;
  if (space.status === 'setup' || space.status === 'blocked') return 0;
  return 1;
}

/**
 * A space's small phase track: the steps behind it finished, the one it is on yellow when it waits
 * on you and green while it runs, blue for the PR in review, and all green once done.
 */
export function trackOf(space: Pick<Space, 'status' | 'engine'>): TickState[] {
  if (space.status === 'blocked') return TRACK_STEPS.map(() => 'todo');
  const at = trackStep(space);
  const here: TickState =
    space.status === 'review'
      ? 'review'
      : space.status === 'needs' || space.status === 'idle'
        ? 'now'
        : space.status === 'working' || space.status === 'setup'
          ? 'run'
          : 'todo';
  const ticks: TickState[] = TRACK_STEPS.map((_, i) => (i < at ? 'done' : i === at ? here : 'todo'));
  // Past Checks with a PR: the Checks step is the PR's CI, red while it fails, running while it runs.
  const ci = space.engine?.ci;
  if (at > CHECKS_STEP && ci === 'failing') ticks[CHECKS_STEP] = 'fail';
  else if (at > CHECKS_STEP && ci === 'pending') ticks[CHECKS_STEP] = 'run';
  return ticks;
}

/** Where Checks sits in the track. */
const CHECKS_STEP = 2;

/** The track in words, for screen readers: "Step 2 of 5, Build, waits on you". */
export function trackLabel(space: Pick<Space, 'status' | 'engine'>): string {
  if (space.status === 'done') return 'All 5 steps done';
  if (space.status === 'blocked')
    return space.engine?.sealedReview
      ? 'Waits for your check of the branch, before Plan'
      : 'Setup failed before Plan';
  const at = Math.min(trackStep(space), TRACK_STEPS.length - 1);
  const ci =
    space.engine?.ci === 'failing'
      ? ', checks failing'
      : space.engine?.ci === 'pending'
        ? ', checks running'
        : '';
  return `Step ${at + 1} of ${TRACK_STEPS.length}, ${TRACK_STEPS[at]}, ${STATUS_LABEL[space.status].toLowerCase()}${ci}`;
}

/** The pill tone for a space's state: yellow waits on you, green runs, blue in review. */
export const STATE_TONE: Record<Space['status'], 'yellow' | 'green' | 'blue' | 'orange' | 'red' | 'muted'> = {
  needs: 'yellow',
  idle: 'yellow',
  working: 'green',
  setup: 'green',
  review: 'blue',
  paused: 'orange',
  blocked: 'red',
  done: 'green',
};
