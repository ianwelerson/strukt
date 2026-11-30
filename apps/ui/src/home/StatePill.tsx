import { Pill } from '@strukt/ui-kit';
import { statusWordOf, type Space } from '../data/sample';
import { reviewStateOf, STATE_TONE_OF, STATE_WORD } from '../data/spaceState';
import { STATE_TONE } from '../data/track';

/** A space's state in a word for Home: in review, its PR's own (Draft PR, PR approved, Closed). */
export function stateWordOf(space: Pick<Space, 'status' | 'engine'>): string {
  const pr = reviewStateOf(space);
  return pr ? STATE_WORD[pr] : statusWordOf(space);
}

/** That word as a pill, in its state's tone. */
export function StatePill({ space }: { space: Pick<Space, 'status' | 'engine'> }) {
  const pr = reviewStateOf(space);
  const check = space.status === 'blocked' && space.engine?.sealedReview;
  const tone = pr ? STATE_TONE_OF[pr] : check ? STATE_TONE_OF.check : STATE_TONE[space.status];
  return <Pill tone={tone}>{stateWordOf(space)}</Pill>;
}
