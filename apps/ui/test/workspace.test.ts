import type { BridgeEvent, EngineStatus, StruktBridge } from '@strukt/shared/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { needsYouOf, spacesNeedingYou, toProject, toSpace, useWorkspace } from '../src/data/workspace';

afterEach(() => {
  delete (window as { strukt?: StruktBridge }).strukt;
  // Each test is a fresh window that has read nothing yet.
  useWorkspace.setState({ engine: 'connecting', source: 'none', projects: [], spaces: [], needsYou: {} });
});

describe('workspace data', () => {
  it('maps engine records to the shell', () => {
    expect(
      toProject({ id: 'p1', name: 'web', appPath: 'apps/web', repoPath: '/code/harbor' }, 0),
    ).toMatchObject({
      id: 'p1',
      name: 'web',
      sub: 'harbor/apps/web',
      repo: 'harbor',
      letter: 'W',
    });
    // Apps of one repo share its color and show their own initial, with no badge.
    const api = toProject({ id: 'p3', name: 'api', appPath: 'apps/api', repoPath: '/code/harbor' }, 2, [
      { id: 'p1', name: 'web', appPath: 'apps/web', repoPath: '/code/harbor' },
      { id: 'p3', name: 'api', appPath: 'apps/api', repoPath: '/code/harbor' },
    ]);
    expect(api.letter).toBe('A');
    expect(api.badge).toBeUndefined();
    expect(api.color).toBe(
      toProject({ id: 'p1', name: 'web', appPath: 'apps/web', repoPath: '/code/harbor' }, 0).color,
    );
    expect(toProject({ id: 'p2', name: 'harbor', appPath: '.', repoPath: '/code/harbor' }, 1)).toMatchObject({
      sub: 'repo',
      letter: 'H',
    });
    expect(
      toSpace({ id: 's1', projectId: 'p1', title: 'T', status: 'waiting', branch: 'b', ticket: null }),
    ).toEqual({
      id: 's1',
      projectId: 'p1',
      title: 'T',
      status: 'needs',
      branch: 'b',
      mode: 'editor',
    });
  });

  it('loads from the engine when connected', async () => {
    const query = vi.fn(async (path: string, _input?: unknown) =>
      path === 'projects.list'
        ? [{ id: 'p1', name: 'api', appPath: '.', repoPath: '/x/api' }]
        : [{ id: 's1', projectId: 'p1', title: 'Real space', status: 'working', branch: 'real' }],
    );
    (window as { strukt?: unknown }).strukt = {
      engineStatus: async () => 'connected',
      query,
    } as unknown as StruktBridge;
    await useWorkspace.getState().load();
    const s = useWorkspace.getState();
    expect(s.source).toBe('engine');
    expect(s.projects[0]!.sub).toBe('repo');
    expect(s.spaces.map((x) => x.title)).toEqual(['Real space']);
    expect(query).toHaveBeenCalledWith('spaces.list', {});
  });

  it('never shows sample data in the app when the engine is offline', async () => {
    (window as { strukt?: unknown }).strukt = {
      engineStatus: async () => 'offline',
      query: vi.fn(),
    } as unknown as StruktBridge;
    await useWorkspace.getState().load();
    expect(useWorkspace.getState()).toMatchObject({
      engine: 'offline',
      source: 'none',
      spaces: [],
      projects: [],
    });
  });

  it('fills in by itself when the engine comes, and keeps its data through a short reconnect', async () => {
    const statusListeners = new Set<(s: EngineStatus) => void>();
    const query = vi.fn(async (path: string, _input?: unknown) =>
      path === 'projects.list'
        ? [{ id: 'p1', name: 'api', appPath: '.', repoPath: '/x/api' }]
        : path === 'spaces.list'
          ? [{ id: 's1', projectId: 'p1', title: 'Real space', status: 'working', branch: 'real' }]
          : null,
    );
    let status: EngineStatus = 'offline';
    (window as { strukt?: unknown }).strukt = {
      engineStatus: async () => status,
      onEngineStatus: (fn: (s: EngineStatus) => void) => {
        statusListeners.add(fn);
        return () => statusListeners.delete(fn);
      },
      query,
    } as unknown as StruktBridge;
    await useWorkspace.getState().load();
    expect(useWorkspace.getState()).toMatchObject({ engine: 'offline', source: 'none' });
    // The engine answers: the main process says so, and the window reads everything.
    status = 'connected';
    for (const fn of statusListeners) fn('connected');
    await vi.waitFor(() => expect(useWorkspace.getState().source).toBe('engine'));
    expect(useWorkspace.getState().spaces.map((s) => s.title)).toEqual(['Real space']);
    // It restarts: the spaces stay on screen while the app finds it again.
    for (const fn of statusListeners) fn('connecting');
    expect(useWorkspace.getState()).toMatchObject({ engine: 'connecting', source: 'engine' });
    expect(useWorkspace.getState().spaces).toHaveLength(1);
  });

  it('re-reads spaces and Needs you on engine events instead of polling', async () => {
    const eventListeners = new Set<(e: BridgeEvent) => void>();
    const query = vi.fn(async (path: string, _input?: unknown) =>
      path === 'inbox.needsYou' ? { bySpace: { s1: 1 } } : path.endsWith('.list') ? [] : null,
    );
    (window as { strukt?: unknown }).strukt = {
      engineStatus: async () => 'connected',
      onEngineEvent: (fn: (e: BridgeEvent) => void) => {
        eventListeners.add(fn);
        return () => eventListeners.delete(fn);
      },
      query,
    } as unknown as StruktBridge;
    await useWorkspace.getState().load();
    await vi.waitFor(() => expect(query).toHaveBeenCalledWith('inbox.needsYou'));
    query.mockClear();
    const send = (type: string) => {
      for (const fn of eventListeners)
        fn({ seq: 1, at: 1, type: type as BridgeEvent['type'], subjectId: 's1', data: {} });
    };
    send('inbox.added');
    await vi.waitFor(() => expect(query).toHaveBeenCalledWith('inbox.needsYou'));
    expect(query).not.toHaveBeenCalledWith('spaces.list', {});
    // A burst of setup steps reads the spaces once.
    send('space.setup_step');
    send('space.setup_step');
    send('space.ready');
    await vi.waitFor(() => expect(query).toHaveBeenCalledWith('spaces.list', {}));
    await new Promise((r) => setTimeout(r, 300));
    expect(
      query.mock.calls.filter(
        ([p, i]) => p === 'spaces.list' && !(i as { status?: unknown } | undefined)?.status,
      ),
    ).toHaveLength(1);
  });
});

describe('Needs you', () => {
  const space = (id: string, status: string) =>
    toSpace({ id, projectId: 'p1', title: id, status, branch: id } as Parameters<typeof toSpace>[0]);
  it('counts spaces asking: open Inbox cards, a turn waiting on you, a blocked setup', () => {
    const spaces = [
      space('a', 'working'),
      space('b', 'waiting'),
      space('c', 'blocked'),
      space('d', 'working'),
    ];
    const cards = { a: 2 };
    expect(spaces.map((s) => needsYouOf(s, cards))).toEqual([2, 1, 1, 0]);
    expect(spacesNeedingYou(spaces, cards)).toBe(3);
    expect(spacesNeedingYou(spaces, {})).toBe(2);
  });

  it('reads the Inbox counts from the engine', async () => {
    (window as { strukt?: unknown }).strukt = {
      query: vi.fn(async () => ({ spaces: 1, cards: 2, bySpace: { s2: 2 } })),
    } as unknown as StruktBridge;
    useWorkspace.setState({ source: 'engine' });
    await useWorkspace.getState().refreshNeeds();
    expect(useWorkspace.getState().needsYou).toEqual({ s2: 2 });
    useWorkspace.setState({ source: 'sample', needsYou: {} });
  });
});
