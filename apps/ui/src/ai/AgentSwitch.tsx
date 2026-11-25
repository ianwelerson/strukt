import { Check, LoaderCircle, Minus, MessageCircleQuestion } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import styles from './Ai.module.css';

/** An agent working in a space, and its state's mark (the same marks as the sidebar). */
export interface SpaceAgent {
  id: string;
  name: string;
  state: 'working' | 'needs' | 'done' | 'signedout';
}

/** The most agents a space's row holds (room for several agents per space, Window v3). */
export const MAX_AGENTS = 4;

const MARK = {
  working: { Icon: LoaderCircle, label: 'Working' },
  needs: { Icon: MessageCircleQuestion, label: 'Needs you' },
  done: { Icon: Check, label: 'Done' },
  signedout: { Icon: Minus, label: 'Signed out' },
} as const;

/**
 * The agent tabs (Window v3): one per agent in the space, with its state's mark, up to four.
 * A space with one agent shows none, since its Ask tabs already name it.
 */
export function AgentSwitch({
  agents,
  current,
  onSelect,
}: {
  agents: readonly SpaceAgent[];
  current: string;
  onSelect: (id: string) => void;
}) {
  const shown = agents.slice(0, MAX_AGENTS);
  if (shown.length < 2) return null;
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = shown.findIndex((a) => a.id === current);
    const to =
      e.key === 'ArrowRight'
        ? shown[(i + 1) % shown.length]
        : e.key === 'ArrowLeft'
          ? shown[(i - 1 + shown.length) % shown.length]
          : e.key === 'Home'
            ? shown[0]
            : e.key === 'End'
              ? shown[shown.length - 1]
              : undefined;
    if (!to) return;
    e.preventDefault();
    onSelect(to.id);
    e.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-agent="${CSS.escape(to.id)}"]`)?.focus();
  };
  return (
    <div className={styles.agentSwitch} role="tablist" aria-label="Agents in this space">
      {shown.map((a) => {
        const { Icon, label } = MARK[a.state];
        const on = a.id === current;
        return (
          <button
            key={a.id}
            type="button"
            role="tab"
            data-agent={a.id}
            aria-selected={on}
            aria-controls="view-content"
            tabIndex={on ? 0 : -1}
            className={styles.agentTab}
            onClick={() => onSelect(a.id)}
            onKeyDown={onKey}
          >
            <Icon size={12} role="img" aria-label={label} />
            {a.name}
          </button>
        );
      })}
    </div>
  );
}

/** The agents of a space from its live session: one today, more once a space runs several. */
export function agentsOf(
  live: { provider: string; status: string } | null | undefined,
  name: string,
): SpaceAgent[] {
  if (!live) return [];
  const state: SpaceAgent['state'] = live.status === 'idle' ? 'done' : 'working';
  return [{ id: live.provider || 'agent', name, state }];
}
