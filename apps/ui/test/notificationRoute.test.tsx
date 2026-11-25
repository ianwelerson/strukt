import { act, render, waitFor } from '@testing-library/react';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { routeFromNotification } from '../src/shell/notificationRoute';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
beforeEach(() => {
  localStorage.clear();
  useUi.setState({ route: { view: 'work' }, dialog: null, features: { ...DEFAULT_FEATURES } });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

describe('a notification’s route (ADR 0018)', () => {
  it('reads views, spaces and projects, and drops the rest', () => {
    expect(routeFromNotification('activity')).toEqual({ view: 'activity' });
    expect(routeFromNotification('reviews')).toEqual({ view: 'reviews' });
    expect(routeFromNotification('inbox')).toEqual({ view: 'home' });
    expect(routeFromNotification('space/spc_1')).toEqual({ space: 'spc_1' });
    expect(routeFromNotification('project/prj_1')).toEqual({ project: 'prj_1' });
    expect(routeFromNotification('nowhere')).toBeNull();
    expect(routeFromNotification('space/a/b')).toBeNull();
    expect(routeFromNotification('thing/x')).toBeNull();
    expect(routeFromNotification('')).toBeNull();
  });

  it('opens the screen Strukt was opened on from a notification', async () => {
    engine = startTestEngine();
    engine.launch.route = `space/${engine.spaceId}`;
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'));
    await waitFor(() => expect(useUi.getState().route).toEqual({ space: engine!.spaceId }));
    // Read once: a reload doesn't go there again.
    expect(engine.launch.route).toBeNull();
  });

  it('opens a clicked notification’s screen while the app is open', async () => {
    engine = startTestEngine();
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'));
    act(() => engine!.clickNotification('activity'));
    expect(useUi.getState().route).toEqual({ view: 'activity' });
    act(() => engine!.clickNotification('who-knows'));
    expect(useUi.getState().route).toEqual({ view: 'activity' });
  });
});
