import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentTabs } from '../src/ai/AskTabs';
import { RIGHT_PANEL, Sash, usePanelWidth } from '../src/editor/Sash';
import { useUi } from '../src/store';
import type { AskTabData } from '../src/ai/types';

const size = { id: 'spc_1:right', ...RIGHT_PANEL };

function Sized() {
  const width = usePanelWidth(size);
  return (
    <div data-testid="panel" style={{ width }}>
      <Sash size={size} edge="right" label="Resize the panel" />
    </div>
  );
}

afterEach(() => useUi.setState({ panelWidths: {} }));

describe('panel sash', () => {
  it('drags, clamps, steps with the keys, resets on double-click and remembers per space', () => {
    render(<Sized />);
    const sash = screen.getByRole('separator', { name: 'Resize the panel' });
    expect(sash.getAttribute('aria-valuenow')).toBe('400');
    sash.setPointerCapture = () => {};
    sash.hasPointerCapture = () => true;
    sash.releasePointerCapture = () => {};
    fireEvent.pointerDown(sash, { button: 0, clientX: 300, pointerId: 1 });
    fireEvent.pointerMove(sash, { clientX: 400, pointerId: 1 });
    fireEvent.pointerUp(sash, { clientX: 400, pointerId: 1 });
    expect(screen.getByTestId('panel').style.width).toBe('500px');
    expect(useUi.getState().panelWidths['spc_1:right']).toBe(500);

    // Never past the largest or smallest width.
    fireEvent.pointerDown(sash, { button: 0, clientX: 0, pointerId: 1 });
    fireEvent.pointerMove(sash, { clientX: 5000, pointerId: 1 });
    fireEvent.pointerUp(sash, { pointerId: 1 });
    expect(sash.getAttribute('aria-valuenow')).toBe(String(RIGHT_PANEL.max));
    fireEvent.keyDown(sash, { key: 'Home' });
    expect(sash.getAttribute('aria-valuenow')).toBe(String(RIGHT_PANEL.min));
    fireEvent.keyDown(sash, { key: 'ArrowRight' });
    expect(sash.getAttribute('aria-valuenow')).toBe(String(RIGHT_PANEL.min + 10));

    fireEvent.doubleClick(sash);
    expect(sash.getAttribute('aria-valuenow')).toBe('400');
    expect(useUi.getState().panelWidths['spc_1:right']).toBeUndefined();
  });
});

const ask = (id: string, title: string): AskTabData => ({
  id,
  spaceId: 'spc_1',
  title,
  createdAt: 0,
  asks: [],
  busy: false,
});

describe('AI panel tabs', () => {
  it('behave like editor tabs: arrow keys, middle click, drag to move, double-click to open', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const onOpen = vi.fn();
    const tabs = [ask('a1', 'Ask one'), ask('a2', 'Ask two')];
    render(
      <AgentTabs
        agent="Claude"
        tabs={tabs}
        current="agent"
        onSelect={onSelect}
        onClose={onClose}
        onOpen={onOpen}
      />,
    );
    const names = () => screen.getAllByRole('tab').map((t) => t.textContent);
    expect(names()).toEqual(['Claude', 'Ask one', 'Ask two']);

    // Only the open tab is in the tab order; arrows move between tabs.
    const claude = screen.getByRole('tab', { name: /Claude/ });
    expect(claude.tabIndex).toBe(0);
    expect(screen.getByRole('tab', { name: /Ask one/ }).tabIndex).toBe(-1);
    fireEvent.keyDown(claude, { key: 'ArrowRight' });
    expect(onSelect).toHaveBeenLastCalledWith('a1');
    fireEvent.keyDown(claude, { key: 'End' });
    expect(onSelect).toHaveBeenLastCalledWith('a2');
    fireEvent.keyDown(claude, { key: 'ArrowLeft' });
    expect(onSelect).toHaveBeenLastCalledWith('a2');

    fireEvent(
      screen.getByRole('tab', { name: /Ask two/ }),
      new MouseEvent('auxclick', { bubbles: true, button: 1 }),
    );
    expect(onClose).toHaveBeenCalledWith('a2');

    // Drag Ask two onto Ask one: it moves before it. The agent's tab doesn't move.
    const two = screen.getByRole('tab', { name: /Ask two/ });
    const one = screen.getByRole('tab', { name: /Ask one/ });
    expect(two.getAttribute('draggable')).toBe('true');
    expect(claude.getAttribute('draggable')).toBe('false');
    const dataTransfer = { setData: () => {}, effectAllowed: '' };
    fireEvent.dragStart(two, { dataTransfer });
    fireEvent.dragOver(one, { dataTransfer });
    fireEvent.drop(one, { dataTransfer });
    expect(names()).toEqual(['Claude', 'Ask two', 'Ask one']);

    await userEvent.dblClick(screen.getByRole('tablist', { name: 'Agents' }));
    expect(onOpen).toHaveBeenCalled();
  });
});
