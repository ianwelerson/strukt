/**
 * Activity on sample data: the process list needs the engine, so it says so rather than
 * claiming nothing runs beside the sample's totals.
 */
import { act, render, screen, within } from '@testing-library/react';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useGovernor } from '../src/data/governor';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';

beforeEach(() => {
  localStorage.clear();
  act(() => {
    useUi.setState({
      route: { view: 'activity' },
      sidebar: {},
      switcherOpen: false,
      dialog: null,
      features: { ...DEFAULT_FEATURES },
    });
    useWorkspace.setState({ source: 'sample' });
    useGovernor.setState({ usage: null });
  });
});

describe('Activity on sample data', () => {
  it('asks for the engine to list processes', async () => {
    render(<App />);
    const processes = await screen.findByRole('region', { name: 'Processes' });
    expect(within(processes).getByText('Connect to the engine to see this.')).toBeTruthy();
    expect(within(processes).queryByText('Nothing is running in a space right now.')).toBeNull();
  });
});
