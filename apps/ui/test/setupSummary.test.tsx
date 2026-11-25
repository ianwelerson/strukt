import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPrefs } from '../src/data/prefs';
import { Onboarding } from '../src/setup/Onboarding';
import { useUi } from '../src/store';

afterEach(() => {
  applyPrefs({ 'experience.mode': 'developer' });
  useUi.setState({ dialog: null, features: { ...DEFAULT_FEATURES } });
});

function openAt(step: 'features' | 'done') {
  act(() => useUi.setState({ dialog: step === 'done' ? { kind: 'setup', step } : { kind: 'setup' } }));
  render(<Onboarding />);
  return screen.getByRole('dialog', { name: 'Set up Strukt' });
}

/** From Welcome to Features: How you build, Code folder, Requirements and AI provider. */
async function walkToFeatures(wizard: HTMLElement) {
  await userEvent.click(within(wizard).getByRole('button', { name: 'Get started' }));
  for (let i = 0; i < 4; i++) await userEvent.click(within(wizard).getByRole('button', { name: 'Continue' }));
  await within(wizard).findByRole('heading', { name: 'What do you want to use?' });
}

describe('setup steps that were skipped', () => {
  it('leaves the editor out of a Vibe coder’s summary, since that step never showed', () => {
    applyPrefs({ 'experience.mode': 'vibe' });
    const wizard = openAt('done');
    expect(within(wizard).getByText('Not chosen')).toBeTruthy();
    expect(within(wizard).queryByText('Not imported')).toBeNull();
  });

  it('still lists the editor for a developer', () => {
    const wizard = openAt('done');
    expect(within(wizard).getByText('Not imported')).toBeTruthy();
  });

  it('only points at Connections when that step comes next', async () => {
    act(() => useUi.setState({ features: { ...DEFAULT_FEATURES, work: false, reviews: false } }));
    const wizard = openAt('features');
    await walkToFeatures(wizard);
    expect(within(wizard).getByText(/always on/).textContent).not.toContain('Connections');
  });

  it('points at Connections when Work or Code Review is on', async () => {
    act(() => useUi.setState({ features: { ...DEFAULT_FEATURES, work: true } }));
    const wizard = openAt('features');
    await walkToFeatures(wizard);
    expect(within(wizard).getByText(/always on/).textContent).toContain('Connections in the next step');
  });
});
