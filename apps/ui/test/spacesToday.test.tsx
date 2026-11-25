/** Spaces today: the window the lanes show, and a lane per open space with its day. */
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Project, Space } from '../src/data/sample';
import { dayWindow, SpacesToday } from '../src/home/SpacesToday';

const H = 3_600_000;
const day = new Date(2026, 10, 19).getTime();
const at = (h: number) => day + h * H;

describe('Spaces today', () => {
  it('shows 9:00 to 17:00 in the morning, earlier when work started earlier', () => {
    const quiet = dayWindow({ from: day, to: at(10), spaces: [] });
    expect([quiet.from, quiet.to]).toEqual([at(9), at(17)]);
    const early = dayWindow({
      from: day,
      to: at(10),
      spaces: [{ spaceId: 's', stretches: [{ kind: 'run', from: at(7.5), to: at(10) }] }],
    });
    expect(early.from).toBe(at(7));
  });

  it('follows the evening instead of keeping the morning, and a long wait doesn’t reach midnight', () => {
    const late = dayWindow({
      from: day,
      to: at(22.8),
      spaces: [{ spaceId: 's', stretches: [{ kind: 'ask', from: day, to: at(22.8) }] }],
    });
    expect(late.from).toBe(at(14));
    expect(late.to).toBe(at(24));
    expect(late.ticks[0]).toBe(at(14));
  });

  it('draws a lane per space that opens it, with what it did in words', () => {
    const open = vi.fn();
    const spaces = [
      { id: 'a', title: 'Rate-limit the waitlist', status: 'working', projectId: 'p' },
    ] as unknown as Space[];
    const project = () => ({ id: 'p', name: 'api', letter: 'A', color: '#000' }) as unknown as Project;
    render(
      <SpacesToday
        today={{
          from: day,
          to: at(12),
          spaces: [{ spaceId: 'a', stretches: [{ kind: 'run', from: at(9), to: at(12) }] }],
        }}
        spaces={spaces}
        project={project}
        onOpen={open}
      />,
    );
    const panel = screen.getByRole('region', { name: 'Spaces today' });
    const lane = within(panel).getByRole('button', { name: /^Rate-limit the waitlist/ });
    expect(lane.getAttribute('aria-label')).toMatch(/Rate-limit the waitlist, Working\. Today: working 9:00/);
    lane.click();
    expect(open).toHaveBeenCalledWith('a');
    expect(panel.textContent).not.toContain('undefined');
  });
});

describe('Home Overview (sample data)', () => {
  it('shows the morning brief, and the chat beside it on request', async () => {
    const { App } = await import('../src/App');
    const { useUi } = await import('../src/store');
    const { act } = await import('@testing-library/react');
    const userEvent = (await import('@testing-library/user-event')).default;
    act(() => useUi.setState({ route: { view: 'home' }, homeTab: 'overview', homeSideChat: false }));
    render(<App />);
    const brief = await screen.findByRole('region', { name: 'Morning brief' });
    // The chat's lead-in goes: the panel's title says what it is.
    expect(brief.textContent).toContain('PR #49 got Maya’s approval overnight.');
    expect(brief.textContent).not.toContain('Since you last looked');
    expect(screen.getByRole('region', { name: 'Spaces today' })).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Chat beside the overview' }));
    const side = await screen.findByRole('complementary', { name: 'Home chat' });
    expect(within(side).getByText('Knows every project and space')).toBeTruthy();
    // The side column is the chat's now: the brief and the queue step aside.
    expect(screen.queryByRole('region', { name: 'Morning brief' })).toBeNull();
    expect(useUi.getState().homeSideChat).toBe(true);
    await userEvent.click(within(side).getByRole('button', { name: 'Open the chat' }));
    expect(useUi.getState().homeTab).toBe('chat');
    act(() => useUi.setState({ homeSideChat: false }));
  });
});
