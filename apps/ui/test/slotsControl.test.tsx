/**
 * The slots control: the mode in a dropdown above one number with − and +, an info mark that
 * says what the number means, and a project's cap that goes up to the app's number.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { catalogEntry, DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { CatalogRows, useExplained, type SettingsLevel } from '../src/settings/CatalogForm';
import { SlotsControl } from '../src/settings/SlotsControl';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

const slow = { timeout: 8000 };

describe('SlotsControl', () => {
  it('changes the mode from the dropdown and edits the number of the picked mode', async () => {
    const onMode = vi.fn();
    const onNumber = vi.fn();
    const { rerender } = render(
      <SlotsControl mode="auto" ceiling={4} fixed={2} onMode={onMode} onNumber={onNumber} />,
    );
    const field = screen.getByRole('spinbutton', { name: 'Most spaces at once' });
    expect((field as HTMLInputElement).value).toBe('4');
    await userEvent.click(screen.getByRole('button', { name: 'Increase Most spaces at once' }));
    expect(onNumber).toHaveBeenLastCalledWith('queue.slots.ceiling', 5);

    await userEvent.click(screen.getByRole('button', { name: 'Mode' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /Fixed/ }));
    expect(onMode).toHaveBeenCalledWith('fixed');

    rerender(<SlotsControl mode="fixed" ceiling={4} fixed={2} onMode={onMode} onNumber={onNumber} />);
    expect(screen.getByRole('button', { name: 'Mode' }).textContent).toContain('Fixed');
    expect(screen.queryByRole('spinbutton', { name: 'Most spaces at once' })).toBeNull();
    const fixed = screen.getByRole('spinbutton', { name: 'Spaces at once' });
    expect((fixed as HTMLInputElement).value).toBe('2');
    await userEvent.click(screen.getByRole('button', { name: 'Decrease Spaces at once' }));
    expect(onNumber).toHaveBeenLastCalledWith('queue.slots.fixed', 1);
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('has an info mark with a name that says what the number means', async () => {
    render(<SlotsControl mode="fixed" ceiling={4} fixed={2} onMode={() => {}} onNumber={() => {}} />);
    const info = screen.getByRole('button', { name: 'About Exactly' });
    await userEvent.hover(info);
    expect((await screen.findAllByText(/Memory can still hold new starts/)).length).toBeGreaterThan(0);
  });
});

describe('slots in Settings', () => {
  let engine: TestEngine;
  beforeEach(() => {
    localStorage.clear();
    useUi.setState({
      route: { view: 'settings' },
      settingsSection: 'work',
      dialog: null,
      features: { ...DEFAULT_FEATURES },
    });
    engine = startTestEngine();
  });
  afterEach(async () => {
    await engine.close();
  });

  it('shows mode and number as one row in Work and queue, saving each setting', async () => {
    render(<App />);
    const control = await screen.findByTestId('slots-control', {}, slow);
    expect(screen.queryByRole('spinbutton', { name: 'Fixed count' })).toBeNull();
    await userEvent.click(within(control).getByRole('button', { name: 'Increase Most spaces at once' }));
    await waitFor(() => expect(engine.core.settings.get()['queue.slots.ceiling']).toBe(5), slow);
    await userEvent.click(within(control).getByRole('button', { name: 'Mode' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /Fixed/ }));
    await waitFor(() => expect(engine.core.settings.get()['queue.slots.mode']).toBe('fixed'), slow);
    await userEvent.click(
      await within(control).findByRole('button', { name: 'Increase Spaces at once' }, slow),
    );
    await waitFor(() => expect(engine.core.settings.get()['queue.slots.fixed']).toBe(3), slow);
    expect(engine.core.settings.get()['queue.slots.ceiling']).toBe(5);
  });

  function ProjectCap({ id }: { id: string }) {
    const level: SettingsLevel = { scope: 'project', id };
    const state = useExplained(level);
    return <CatalogRows entries={[catalogEntry('queue.slots.perProject')!]} level={level} state={state} />;
  }

  it('caps a project at the app’s number for the picked mode, and reads a higher cap as it', async () => {
    engine.core.settings.set({ key: 'queue.slots.mode', value: 'fixed' });
    engine.core.settings.set({ key: 'queue.slots.fixed', value: 3 });
    engine.core.settings.set({
      key: 'queue.slots.perProject',
      value: 9,
      scope: { scope: 'project', id: engine.projectId },
    });
    const { unmount } = render(<ProjectCap id={engine.projectId} />);
    const cap = await screen.findByRole('spinbutton', { name: 'Spaces at once for this project' }, slow);
    expect(cap.getAttribute('aria-valuemax')).toBe('3');
    expect((cap as HTMLInputElement).value).toBe('3');
    expect(screen.getByText(/Up to 3, the app’s limit\. 0 means no limit beyond the app’s\./)).toBeTruthy();
    unmount();

    engine.core.settings.set({ key: 'queue.slots.mode', value: 'auto' });
    render(<ProjectCap id={engine.projectId} />);
    const auto = await screen.findByRole('spinbutton', { name: 'Spaces at once for this project' }, slow);
    expect(auto.getAttribute('aria-valuemax')).toBe('4');
    expect((auto as HTMLInputElement).value).toBe('4');
  });
});
