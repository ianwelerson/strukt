/**
 * A polite live region for a space's conversation: a screen reader hears when a card starts
 * waiting on you, when the agent starts working and when its turn ends, without looking.
 */
import styles from './Ai.module.css';
import type { Timeline } from './types';

/** What the region says for this state of the conversation. */
export function announcement(timeline: Pick<Timeline, 'live' | 'cards'> | null, agent: string): string {
  if (!timeline) return '';
  const open = (timeline.cards ?? []).filter((c) => c.state === 'open');
  if (open.length) {
    const first = open[0]!;
    const what = first.kind === 'question' ? `${agent} asks: ${first.title}` : first.title;
    return open.length === 1 ? `Needs you. ${what}` : `${open.length} cards need you. ${what}`;
  }
  return timeline.live.status === 'idle' ? `${agent} finished its turn` : `${agent} is working`;
}

export function Announce({
  timeline,
  agent,
}: {
  timeline: Pick<Timeline, 'live' | 'cards'> | null;
  agent: string;
}) {
  return (
    <p className={styles.srOnly} aria-live="polite" data-testid="announce">
      {announcement(timeline, agent)}
    </p>
  );
}
