import { useShallow } from 'zustand/react/shallow';
import { create } from 'zustand';
import { useTravel, type TurnHold } from '../travel/useTravel';
import type { PrSummary, Space, SpaceStatus } from './sample';

/**
 * What a space is doing, in the words the whole app uses (Window v3, ADR 0069): the sidebar row,
 * the bar's pill, Home, the switcher and the status bar all read this one list.
 */
export type SpaceState =
  | 'needs'
  | 'working'
  | 'memory'
  | 'usage'
  | 'signin'
  | 'offline'
  | 'setup'
  | 'failed'
  | 'check'
  | 'draft'
  | 'pr'
  | 'approved'
  | 'changes'
  | 'closed'
  | 'merged'
  | 'paused'
  | 'idle'
  | 'archived';

export const STATE_WORD: Record<SpaceState, string> = {
  needs: 'Needs you',
  working: 'Working',
  memory: 'Paused for memory',
  usage: 'Paused for usage',
  signin: 'Sign-in failed',
  offline: 'Offline',
  setup: 'Setting up',
  failed: 'Setup failed',
  check: 'Check the branch',
  draft: 'Draft PR',
  pr: 'PR open',
  approved: 'PR approved',
  changes: 'Changes requested',
  closed: 'Closed',
  merged: 'Merged',
  paused: 'Paused',
  idle: 'Needs you',
  archived: 'Archived',
};

/** The pill and mark tone for each state. */
export const STATE_TONE_OF: Record<
  SpaceState,
  'yellow' | 'green' | 'blue' | 'orange' | 'red' | 'muted' | 'cyan'
> = {
  needs: 'yellow',
  idle: 'yellow',
  working: 'green',
  memory: 'orange',
  usage: 'orange',
  paused: 'orange',
  signin: 'red',
  offline: 'muted',
  setup: 'cyan',
  failed: 'red',
  check: 'yellow',
  draft: 'blue',
  pr: 'blue',
  approved: 'green',
  changes: 'orange',
  closed: 'muted',
  merged: 'green',
  archived: 'muted',
};

/** What the engine and this window know beyond the space's own status. */
export interface StateFacts {
  /** The engine's hold on the space's next turn, if any. */
  hold?: TurnHold | null;
  /** Its chat's latest turn ended in a sign-in error. */
  signInFailed?: boolean;
  /** The PR's review decision, when the space's own PR summary isn't there (sample data). */
  approved?: boolean;
  draft?: boolean;
}

/**
 * The state of a space in review, from its PR as last polled: closed or merged, changes
 * requested, a draft, approved, or open. Changes requested comes before a draft (someone waits
 * on an answer), and a draft before approved (marking it ready comes first).
 */
export function prStateOf(pr: PrSummary | null | undefined, facts: StateFacts = {}): SpaceState {
  if (!pr) return facts.approved ? 'approved' : facts.draft ? 'draft' : 'pr';
  if (pr.state === 'merged') return 'merged';
  if (pr.state === 'closed') return 'closed';
  if (pr.review === 'changes_requested') return 'changes';
  if (pr.draft) return 'draft';
  if (pr.review === 'approved') return 'approved';
  return 'pr';
}

/**
 * Where only a space's status is at hand (Home, Work): a space in review whose PR the engine
 * polled takes the PR's word and tone (Draft PR, PR approved, Changes requested). Null keeps the
 * status's own word.
 */
export function reviewStateOf(space: Pick<Space, 'status' | 'engine'>): SpaceState | null {
  const pr = space.engine?.prStatus;
  return space.status === 'review' && pr ? prStateOf(pr) : null;
}

/** Every state a space in review can be in. */
export const PR_STATES: readonly SpaceState[] = ['draft', 'pr', 'approved', 'changes', 'closed'];

/**
 * A state in words with its PR's number, where there is one: "Draft PR #48", "PR #48 open",
 * "PR #48 approved", "Changes requested on #48", "PR #48 closed". Other states keep their word.
 */
export function stateWithPr(space: Pick<Space, 'engine'>, st: SpaceState): string {
  const n = space.engine?.prStatus?.number;
  const pr = n ? `#${n}` : space.engine?.pr?.key;
  if (!pr) return STATE_WORD[st];
  if (st === 'draft') return `Draft PR ${pr}`;
  if (st === 'pr') return `PR ${pr} open`;
  if (st === 'approved') return `PR ${pr} approved`;
  if (st === 'changes') return `Changes requested on ${pr}`;
  if (st === 'closed') return `PR ${pr} closed`;
  return `${STATE_WORD[st]}, PR ${pr}`;
}

/** A space's state from its status and the facts around it. */
export function spaceState(
  space: Pick<Space, 'status'> & { engine?: Space['engine'] },
  facts: StateFacts = {},
): SpaceState {
  const engine = space.engine?.status;
  if (engine === 'archived') return 'archived';
  const s: SpaceStatus = space.status;
  if (s === 'setup') return 'setup';
  // Blocked on your check of the sealed files the branch changes, not on a failed setup.
  if (s === 'blocked') return space.engine?.sealedReview ? 'check' : 'failed';
  // A finished space: its PR merged (Strukt never merges, you do on the code host).
  if (s === 'done') return 'merged';
  if (facts.signInFailed) return 'signin';
  const hold = facts.hold;
  if (hold?.reason === 'offline') return 'offline';
  if (hold?.reason === 'usage_limit' || hold?.reason === 'budget') return 'usage';
  if (hold?.reason === 'memory') return 'memory';
  if (s === 'paused') return 'memory';
  if (s === 'review') return prStateOf(space.engine?.prStatus, facts);
  if (s === 'working') return 'working';
  return 'needs';
}

/** Spaces whose chat's latest turn ended in a sign-in error, as this window saw them. */
export const useSignIns = create<{ failed: Record<string, boolean>; set: (id: string, on: boolean) => void }>(
  (set, get) => ({
    failed: {},
    set: (id, on) => {
      if (Boolean(get().failed[id]) === on) return;
      const failed = { ...get().failed };
      if (on) failed[id] = true;
      else delete failed[id];
      set({ failed });
    },
  }),
);

/** The facts for one space, from the stores that hold them. */
export function useStateFacts(spaceId: string): StateFacts {
  const hold = useTravel((s) => s.status.held.find((h) => h.spaceId === spaceId)?.hold ?? null);
  const signInFailed = useSignIns((s) => Boolean(s.failed[spaceId]));
  return { hold, signInFailed };
}

/** A space's state, live. */
export function useSpaceState(space: Pick<Space, 'id' | 'status' | 'engine'>): SpaceState {
  return spaceState(space, useStateFacts(space.id));
}

/** Every space's facts at once (the sidebar, the switcher). */
export function useAllFacts(): (id: string) => StateFacts {
  const held = useTravel(useShallow((s) => s.status.held));
  const failed = useSignIns((s) => s.failed);
  return (id) => ({
    hold: held.find((h) => h.spaceId === id)?.hold ?? null,
    signInFailed: Boolean(failed[id]),
  });
}

/**
 * The sidebar's group for a state, by state: Needs you (with sign-in failed, a failed setup and a
 * PR closed without merging, since what happens next is yours), Working (with setting up), In
 * review (every open PR state) and Paused (memory, usage, offline). Merged spaces fold into Done.
 */
export function groupOfState(st: SpaceState): Exclude<SpaceStatus, 'idle' | 'setup' | 'blocked'> {
  if (st === 'working' || st === 'setup') return 'working';
  if (st === 'closed') return 'needs';
  if (PR_STATES.includes(st)) return 'review';
  if (st === 'memory' || st === 'usage' || st === 'offline' || st === 'paused') return 'paused';
  if (st === 'merged' || st === 'archived') return 'done';
  return 'needs';
}

/** Counted as running: working, or setting up (both take a run slot). */
export const isRunning = (s: Pick<Space, 'status'>) => s.status === 'working' || s.status === 'setup';
