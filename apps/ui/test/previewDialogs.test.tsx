/**
 * The browser preview has no engine: dialogs that read from it still open and say what they
 * need, instead of taking the whole window down.
 */
import { act, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CreateProject } from '../src/projects/CreateProject';
import { useUi } from '../src/store';

afterEach(() => useUi.setState({ dialog: null }));

describe('without the engine', () => {
  it('opens Create a new project and says it needs the app', async () => {
    act(() => useUi.setState({ dialog: { kind: 'createProject' } }));
    render(<CreateProject />);
    const dialog = screen.getByRole('dialog', { name: 'Create a new project' });
    expect(await within(dialog).findByText('Creating a project needs the Strukt app.')).toBeTruthy();
    expect(within(dialog).getByRole('heading', { name: 'Pick a starter' })).toBeTruthy();
  });
});
