/** Window v3's agent tabs: one per agent, up to four, shown only once a space has more than one. */
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { AgentSwitch, agentsOf, MAX_AGENTS, type SpaceAgent } from '../src/ai/AgentSwitch';

const agent = (id: string, state: SpaceAgent['state'] = 'working'): SpaceAgent => ({ id, name: id, state });

function Row({ agents }: { agents: SpaceAgent[] }) {
  const [on, setOn] = useState(agents[0]?.id ?? '');
  return <AgentSwitch agents={agents} current={on} onSelect={setOn} />;
}

describe('agent tabs', () => {
  it('show nothing with one agent, the only case today', () => {
    const { container } = render(<Row agents={agentsOf({ provider: 'claude', status: 'idle' }, 'Claude')} />);
    expect(container.textContent).toBe('');
    expect(screen.queryByRole('tablist', { name: 'Agents in this space' })).toBeNull();
  });

  it('show each agent with its state mark, up to four', () => {
    render(
      <Row
        agents={[agent('A'), agent('B', 'needs'), agent('C', 'done'), agent('D', 'signedout'), agent('E')]}
      />,
    );
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(MAX_AGENTS);
    expect(tabs.map((t) => t.querySelector('[role="img"]')?.getAttribute('aria-label'))).toEqual([
      'Working',
      'Needs you',
      'Done',
      'Signed out',
    ]);
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it('move with the arrow keys, Home and End', () => {
    render(<Row agents={[agent('A'), agent('B'), agent('C')]} />);
    const first = screen.getByRole('tab', { name: /A/ });
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: /B/ }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(screen.getByRole('tab', { name: /B/ }), { key: 'End' });
    expect(screen.getByRole('tab', { name: /C/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('read one agent from the live session, working or done', () => {
    expect(agentsOf({ provider: 'claude', status: 'working' }, 'Claude')).toEqual([
      { id: 'claude', name: 'Claude', state: 'working' },
    ]);
    expect(agentsOf(null, 'Claude')).toEqual([]);
  });
});
