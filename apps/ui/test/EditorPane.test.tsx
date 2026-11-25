import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OpenedEditor, StruktBridge } from '@strukt/shared/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { frameHost, frameUrl } from '@strukt/editor/frame';
import { TERMINAL_MESSAGE } from '@strukt/editor/workbench';
import { useDrafts } from '../src/ai/drafts';
import { useWorkspace } from '../src/data/workspace';
import {
  EditorFrames,
  followServer,
  frameTargetOrigin,
  openInEditor,
  resetWindowUsed,
  SETTLE_MS,
  windowUsed,
  SHIP_MESSAGE,
} from '../src/editor/EditorFrames';
import { useUi } from '../src/store';
import { parseEditorState, promote, sameEditorState, useEditorPool } from '../src/editor/pool';
import { EditorPane, startingText } from '../src/views/EditorPane';
import { BackgroundInstalls } from '../src/shell/StatusBar';

const origin = (spaceId: string) => `strukt-editor://${frameHost(spaceId)}`;

const opened = (spaceId: string, generation = 1): OpenedEditor => ({
  url: frameUrl(spaceId),
  config: {
    spaceId,
    remoteAuthority: '127.0.0.1:50000',
    connectionToken: 'secret-token-0123456789',
    folder: `/spaces/${spaceId}`,
  },
  generation,
});

function withBridge(openEditor: StruktBridge['openEditor'], extra: Partial<StruktBridge> = {}) {
  window.strukt = {
    openEditor,
    query: vi.fn(async () => ({ state: 'running', generation: 1, lastError: null })),
    write: vi.fn(async () => ({ ok: true })),
    ...extra,
  } as unknown as StruktBridge;
  useWorkspace.setState({ source: 'engine', engine: 'connected' });
}

afterEach(() => {
  resetWindowUsed();
  delete window.strukt;
  useEditorPool.getState().reset();
  useWorkspace.setState({ source: 'sample', engine: 'browser' });
});

const frameFor = (title: string) => screen.getByTitle(`Editor for ${title}`) as HTMLIFrameElement;

/** A message from the frame's window, as the browser would deliver it. */
function fromFrame(frame: HTMLIFrameElement, data: unknown, origin = frameTargetOrigin(frame.src)!) {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, origin, source: frame.contentWindow }));
  });
}

const milestone = (frame: HTMLIFrameElement, spaceId: string, name: string, wall = Date.now()) =>
  fromFrame(frame, { type: 'strukt-editor', spaceId, milestone: name, at: 1, wall });

function App({ spaceId, title }: { spaceId: string | null; title: string }) {
  return (
    <>
      <EditorFrames />
      {spaceId ? <EditorPane spaceId={spaceId} title={title} /> : <p>Elsewhere</p>}
    </>
  );
}

describe('editor pool under tight memory', () => {
  afterEach(() => useEditorPool.getState().reset());

  it('keeps only the frame you are in while memory is tight, then warms up again', () => {
    const pool = useEditorPool.getState();
    pool.show('a', 'A');
    pool.show('b', 'B');
    pool.show('c', 'C');
    expect(useEditorPool.getState().order).toEqual(['c', 'b', 'a']);
    useEditorPool.getState().setTight(true);
    expect(useEditorPool.getState().order).toEqual(['c']);
    expect(Object.keys(useEditorPool.getState().frames)).toEqual(['c']);
    expect(useEditorPool.getState().slept).toEqual(expect.arrayContaining(['a', 'b']));
    useEditorPool.getState().show('a', 'A');
    expect(useEditorPool.getState().order).toEqual(['a']);
    useEditorPool.getState().setTight(false);
    useEditorPool.getState().show('b', 'B');
    expect(useEditorPool.getState().order).toEqual(['b', 'a']);
  });

  it('keeps one other frame while memory is only tight, so going back and forth never reloads', () => {
    const pool = useEditorPool.getState();
    pool.show('a', 'A');
    pool.show('b', 'B');
    pool.show('c', 'C');
    useEditorPool.getState().setTight(true, 1);
    expect(useEditorPool.getState().order).toEqual(['c', 'b']);
    expect(useEditorPool.getState().slept).toEqual(['a']);
    // Back and forth between the two: both stay loaded, nothing wakes.
    for (const id of ['b', 'c', 'b', 'c']) useEditorPool.getState().show(id, id.toUpperCase());
    expect(useEditorPool.getState().order).toEqual(['c', 'b']);
    expect(useEditorPool.getState().frames.b?.attempt).toBe(1);
    // Worse (critical): only the one you're in.
    useEditorPool.getState().setTight(true, 0);
    expect(useEditorPool.getState().order).toEqual(['c']);
  });

  it("keeps a priority space's editor before more recent ones, and sleeps it only at critical", () => {
    const pool = useEditorPool.getState();
    pool.show('a', 'A');
    pool.show('b', 'B');
    pool.show('c', 'C');
    useEditorPool.getState().setTight(true, 1, new Set(['a']));
    expect(useEditorPool.getState().order).toEqual(['c', 'a']);
    expect(useEditorPool.getState().slept).toEqual(['b']);
    useEditorPool.getState().setTight(true, 0, new Set(['a']));
    expect(useEditorPool.getState().order).toEqual(['c']);
  });
});

describe('warm editors setting', () => {
  afterEach(() => useEditorPool.getState().reset());

  it('keeps as many frames warm as the setting says, and applies a change at once', () => {
    const pool = () => useEditorPool.getState();
    pool().setWarm(1);
    pool().show('a', 'A');
    pool().show('b', 'B');
    pool().show('c', 'C');
    expect(pool().order).toEqual(['c', 'b']);
    expect(pool().slept).toEqual(['a']);
    pool().setWarm(3);
    pool().show('d', 'D');
    pool().show('e', 'E');
    expect(pool().order).toEqual(['e', 'd', 'c', 'b']);
    // Fewer: the frame you're in stays, with the most recent others; the rest sleep now.
    pool().show('c', 'C');
    pool().setWarm(1);
    expect(pool().order).toEqual(['c', 'e']);
    expect(Object.keys(pool().frames).sort()).toEqual(['c', 'e']);
    expect(pool().slept).toEqual(expect.arrayContaining(['d', 'b']));
    pool().setWarm(0);
    expect(pool().order).toEqual(['c']);
  });

  it('keeps the setting in range', () => {
    useEditorPool.getState().setWarm(40);
    expect(useEditorPool.getState().warm).toBe(8);
    useEditorPool.getState().setWarm(-3);
    expect(useEditorPool.getState().warm).toBe(0);
  });
});

describe('editor pool order', () => {
  it('keeps the active frame and the two most recent warm; older ones sleep', () => {
    expect(promote([], 'a')).toEqual({ order: ['a'], slept: [] });
    expect(promote(['b', 'a'], 'c')).toEqual({ order: ['c', 'b', 'a'], slept: [] });
    expect(promote(['c', 'b', 'a'], 'd')).toEqual({ order: ['d', 'c', 'b'], slept: ['a'] });
    expect(promote(['c', 'b', 'a'], 'a')).toEqual({ order: ['a', 'c', 'b'], slept: [] });
    expect(promote(['a', 'b'], 'c', 0)).toEqual({ order: ['c'], slept: ['a', 'b'] });
  });
});

describe('editor pane', () => {
  it("says where the editor opens when there's no engine", () => {
    render(<EditorPane spaceId="spc_1" title="Fix login" />);
    expect(screen.getByRole('heading', { name: 'The editor opens in the Strukt app' })).toBeTruthy();
  });

  it('loads the frame without the token in its URL and hands the token over when it asks', async () => {
    const openEditor = vi.fn(async (id: string) => opened(id));
    withBridge(openEditor);
    render(<App spaceId="spc_1" title="Fix login" />);
    expect(screen.getByRole('status').textContent).toContain('Starting the editor');
    const frame = (await screen.findByTitle('Editor for Fix login')) as HTMLIFrameElement;
    expect(openEditor).toHaveBeenCalledWith('spc_1');
    expect(frame.getAttribute('src')).toBe(frameUrl('spc_1'));
    expect(frame.outerHTML).not.toContain('secret-token');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-top-navigation');
    expect(frame.getAttribute('allow')).toBe('clipboard-read; clipboard-write');
    // Transparent until its workbench is restored (drawing, so it shows without a flash); the
    // notice shows meanwhile.
    expect(frame.dataset.state).toBe('warm');
    expect(frame.style.opacity).toBe('0');

    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    // A hello from another origin gets nothing.
    fromFrame(frame, { type: 'strukt-editor-hello', spaceId: 'spc_1' }, origin('spc_2'));
    expect(post).not.toHaveBeenCalled();
    fromFrame(frame, { type: 'strukt-editor-hello', spaceId: 'spc_1' });
    expect(post).toHaveBeenCalledWith(
      { type: 'strukt-editor-config', config: { ...opened('spc_1').config, title: 'Fix login' } },
      origin('spc_1'),
    );

    milestone(frame, 'spc_1', 'restored');
    expect(frame.dataset.state).toBe('active');
    expect(frame.style.visibility).toBe('visible');
    expect(screen.queryByRole('status')).toBeNull();
    expect(useEditorPool.getState().timings.at(-1)).toMatchObject({ spaceId: 'spc_1', kind: 'start' });
    // The app tells the engine an editor is open, so its server isn't stopped as idle.
    expect(window.strukt!.write).toHaveBeenCalledWith('editor.touch', {});
  });

  it('keeps frames warm across spaces and modes, sleeps the oldest and wakes it', async () => {
    const openEditor = vi.fn(async (id: string) => opened(id));
    withBridge(openEditor);
    const { rerender } = render(<App spaceId="spc_a" title="A" />);
    const ready = async (id: string, title: string) => {
      const frame = (await screen.findByTitle(`Editor for ${title}`)) as HTMLIFrameElement;
      milestone(frame, id, 'restored');
      return frame;
    };
    const a = await ready('spc_a', 'A');
    rerender(<App spaceId={null} title="" />);
    // Away from the space (AI mode, another view) the frame stays loaded, hidden.
    expect(frameFor('A')).toBe(a);
    expect(a.dataset.state).toBe('warm');

    rerender(<App spaceId="spc_b" title="B" />);
    await ready('spc_b', 'B');
    rerender(<App spaceId="spc_c" title="C" />);
    await ready('spc_c', 'C');
    expect(openEditor).toHaveBeenCalledTimes(3);

    // Back to A: a warm switch, same frame, no reload.
    const post = vi.spyOn(a.contentWindow!, 'postMessage');
    rerender(<App spaceId="spc_a" title="A" />);
    expect(frameFor('A')).toBe(a);
    expect(a.dataset.state).toBe('active');
    expect(post).toHaveBeenCalledWith({ type: 'strukt-editor-shown' }, origin('spc_a'));
    milestone(a, 'spc_a', 'shown');
    expect(useEditorPool.getState().timings.at(-1)).toMatchObject({ spaceId: 'spc_a', kind: 'switch' });
    expect(openEditor).toHaveBeenCalledTimes(3);

    // A fourth space: B is the least recent, so it sleeps.
    rerender(<App spaceId="spc_d" title="D" />);
    await ready('spc_d', 'D');
    expect(screen.queryByTitle('Editor for B')).toBeNull();
    expect(useEditorPool.getState().order).toEqual(['spc_d', 'spc_a', 'spc_c']);

    rerender(<App spaceId="spc_b" title="B" />);
    expect(screen.getByRole('status').textContent).toBe('Waking language servers…');
    // A waking frame shows as soon as the workbench has drawn, under the notice.
    const waking = (await screen.findByTitle('Editor for B')) as HTMLIFrameElement;
    expect(waking.dataset.state).toBe('warm');
    milestone(waking, 'spc_b', 'initialized');
    expect(waking.dataset.state).toBe('active');
    expect(screen.getByRole('status').textContent).toBe('Waking language servers…');
    await ready('spc_b', 'B');
    expect(useEditorPool.getState().timings.at(-1)).toMatchObject({ spaceId: 'spc_b', kind: 'wake' });
    expect(screen.queryByTitle('Editor for C')).toBeNull();
  });

  it('never moves a loaded frame in the page, which would reload it', async () => {
    withBridge(vi.fn(async (id: string) => opened(id)));
    const { rerender } = render(<App spaceId="spc_c" title="C" />);
    const ready = async (id: string, title: string) =>
      milestone((await screen.findByTitle(`Editor for ${title}`)) as HTMLIFrameElement, id, 'restored');
    await ready('spc_c', 'C');
    rerender(<App spaceId="spc_a" title="A" />);
    await ready('spc_a', 'A');
    rerender(<App spaceId="spc_b" title="B" />);
    await ready('spc_b', 'B');

    // Each warm switch changes which frame is most recent; none may leave the page meanwhile.
    const removed: string[] = [];
    const watcher = new MutationObserver((records) => {
      for (const r of records)
        for (const node of r.removedNodes) if (node instanceof HTMLIFrameElement) removed.push(node.title);
    });
    watcher.observe(screen.getByTestId('editor-frames'), { childList: true });
    for (const [id, title] of [
      ['spc_c', 'C'],
      ['spc_a', 'A'],
      ['spc_c', 'C'],
      ['spc_b', 'B'],
    ] as const) {
      rerender(<App spaceId={id} title={title} />);
      milestone(frameFor(title), id, 'shown');
    }
    await Promise.resolve();
    watcher.disconnect();
    expect(removed).toEqual([]);
    expect(useEditorPool.getState().timings.filter((t) => t.kind === 'switch')).toHaveLength(4);
  });

  it("times a switch on the window's clock, whatever the frame's clock says", async () => {
    withBridge(vi.fn(async (id: string) => opened(id)));
    const { rerender } = render(<App spaceId="spc_a" title="A" />);
    const ready = async (id: string, title: string) =>
      milestone((await screen.findByTitle(`Editor for ${title}`)) as HTMLIFrameElement, id, 'restored');
    await ready('spc_a', 'A');
    rerender(<App spaceId="spc_b" title="B" />);
    await ready('spc_b', 'B');

    // A frame loaded hours after the window: their clocks differ by far more than a switch takes.
    let clock = 1_000;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    try {
      for (const [id, title, skew] of [
        ['spc_a', 'A', 60],
        ['spc_b', 'B', -3_600_000],
        ['spc_a', 'A', 3_600_000],
      ] as const) {
        rerender(<App spaceId={id} title={title} />);
        clock += 25;
        milestone(frameFor(title), id, 'shown', Date.now() + skew);
      }
    } finally {
      now.mockRestore();
    }
    const switches = useEditorPool.getState().timings.filter((t) => t.kind === 'switch');
    expect(switches.map((t) => t.ms)).toEqual([25, 25, 25]);
  });

  it('opens a file from the AI tab once the editor is ready, or at once when it is', async () => {
    const before = useWorkspace.getState().spaces;
    useWorkspace.setState({
      spaces: [
        {
          id: 'spc_1',
          projectId: 'p',
          title: 'Fix login',
          status: 'idle',
          branch: 'fix-login',
          engine: { worktreePath: '/spaces/spc_1' } as never,
        },
      ],
    });
    withBridge(vi.fn(async (id: string) => opened(id)));
    render(<App spaceId="spc_1" title="Fix login" />);
    const frame = (await screen.findByTitle('Editor for Fix login')) as HTMLIFrameElement;
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    const opens = () =>
      post.mock.calls
        .map((c) => c[0] as { command?: string; args?: unknown[] })
        .filter((m) => m.command === 'vscode.open');
    // Still loading: kept until the workbench is restored.
    openInEditor('spc_1', 'src/price.ts');
    openInEditor('spc_1', '../outside.ts');
    expect(opens()).toEqual([]);
    milestone(frame, 'spc_1', 'restored');
    expect(opens()).toEqual([expect.objectContaining({ args: ['/spaces/spc_1/src/price.ts'] })]);
    openInEditor('spc_1', 'src/money.ts');
    expect(opens().at(-1)).toMatchObject({ args: ['/spaces/spc_1/src/money.ts'] });
    useWorkspace.setState({ spaces: before });
  });

  it("sends the workbench's own terminal commands to the space's terminal dock (ADR 0064)", async () => {
    const before = useWorkspace.getState().spaces;
    const query = vi.fn(async () => [
      { id: 'term_1', spaceId: 'spc_1', title: 'zsh', pid: 1, running: null, startedAt: 1 },
    ]);
    withBridge(
      vi.fn(async (id: string) => opened(id)),
      {
        query,
        attachTerminal: () => () => {},
      } as Partial<StruktBridge>,
    );
    useWorkspace.setState({
      spaces: [{ id: 'spc_1', projectId: 'p', title: 'Fix login', status: 'idle', branch: 'fix-login' }],
    });
    act(() => useUi.setState({ terminalDock: {} }));
    render(<EditorFrames />);
    act(() => useEditorPool.getState().show('spc_1', 'Fix login'));
    const frame = (await screen.findByTitle('Editor for Fix login')) as HTMLIFrameElement;
    // Another page can't open it.
    fromFrame(frame, { type: TERMINAL_MESSAGE }, origin('spc_2'));
    expect(useUi.getState().terminalDock).toEqual({});
    // ⌃` in the workbench: the dock opens on the space's terminal, the editor's own stays shut.
    fromFrame(frame, { type: TERMINAL_MESSAGE });
    expect(useUi.getState().terminalDock).toEqual({ spc_1: true });
    // Opening the dock is all it does: the dock starts the first terminal itself, once.
    expect(query).not.toHaveBeenCalledWith('terminals.list', { spaceId: 'spc_1' });
    act(() => useUi.setState({ terminalDock: {} }));
    useWorkspace.setState({ spaces: before });
  });

  it("gives the keys to the editor you came to, unless you're typing in the shell", async () => {
    withBridge(vi.fn(async (id: string) => opened(id)));
    const { rerender } = render(
      <>
        <input aria-label="Message" />
        <App spaceId="spc_a" title="A" />
      </>,
    );
    const a = (await screen.findByTitle('Editor for A')) as HTMLIFrameElement;
    const post = vi.spyOn(a.contentWindow!, 'postMessage');
    // You have clicked in the window.
    fireEvent.pointerDown(document.body);
    milestone(a, 'spc_a', 'restored');
    expect(document.activeElement).toBe(a);
    expect(post).toHaveBeenCalledWith(
      { type: 'strukt-editor-command', command: 'workbench.action.focusActiveEditorGroup' },
      origin('spc_a'),
    );
    // Typing in the composer: a space switch leaves the focus there.
    rerender(
      <>
        <input aria-label="Message" />
        <App spaceId="spc_b" title="B" />
      </>,
    );
    const b = (await screen.findByTitle('Editor for B')) as HTMLIFrameElement;
    screen.getByRole('textbox', { name: 'Message' }).focus();
    milestone(b, 'spc_b', 'restored');
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' }));
  });

  it('leaves the keys with the shell when the app just opened on a space', async () => {
    // Even where the browser counts a gesture (DevTools runs code as one), only your own click
    // or key moves the keys into the editor.
    const nav = navigator as unknown as { userActivation?: unknown };
    const had = Object.getOwnPropertyDescriptor(nav, 'userActivation');
    Object.defineProperty(nav, 'userActivation', { configurable: true, value: { hasBeenActive: true } });
    try {
      withBridge(vi.fn(async (id: string) => opened(id)));
      const { rerender } = render(<App spaceId="spc_a" title="A" />);
      const a = (await screen.findByTitle('Editor for A')) as HTMLIFrameElement;
      const post = vi.spyOn(a.contentWindow!, 'postMessage');
      milestone(a, 'spc_a', 'restored');
      // ⌘K still opens the switcher: nothing moved the focus into the editor.
      expect(document.activeElement).not.toBe(a);
      expect(post).not.toHaveBeenCalledWith(
        { type: 'strukt-editor-command', command: 'workbench.action.focusActiveEditorGroup' },
        origin('spc_a'),
      );
      // Once you press a key in the window, the next editor you go to takes them.
      fireEvent.keyDown(window, { key: 'k', metaKey: true });
      rerender(<App spaceId="spc_b" title="B" />);
      const b = (await screen.findByTitle('Editor for B')) as HTMLIFrameElement;
      milestone(b, 'spc_b', 'restored');
      expect(document.activeElement).toBe(b);
    } finally {
      if (had) Object.defineProperty(nav, 'userActivation', had);
      else delete nav.userActivation;
    }
  });

  it('takes the keys back from an editor that focuses itself as it loads', async () => {
    withBridge(vi.fn(async (id: string) => opened(id)));
    render(
      <>
        <input aria-label="Message" />
        <App spaceId="spc_a" title="A" />
      </>,
    );
    const a = (await screen.findByTitle('Editor for A')) as HTMLIFrameElement;
    const message = screen.getByRole('textbox', { name: 'Message' });
    message.focus();
    // Loading: the workbench focuses itself, and the window loses the focus to it.
    a.focus();
    fireEvent.blur(window);
    await vi.waitFor(() => expect(document.activeElement).toBe(message));
    // Once more as it restores: the keys stay in the composer.
    milestone(a, 'spc_a', 'restored');
    a.focus();
    fireEvent.blur(window);
    await vi.waitFor(() => expect(document.activeElement).toBe(message));
    expect(windowUsed()).toBe(false);
  });

  it('keeps the keys with the window when nothing in the shell had them', async () => {
    withBridge(vi.fn(async (id: string) => opened(id)));
    render(<App spaceId="spc_a" title="A" />);
    const a = (await screen.findByTitle('Editor for A')) as HTMLIFrameElement;
    a.focus();
    fireEvent.blur(window);
    // The keys go to the shell, where ⌘K opens the switcher.
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('editor-frames')));
  });

  it('never moves the keys to a button, which would show its tooltip', async () => {
    withBridge(vi.fn(async (id: string) => opened(id)));
    render(
      <>
        <button type="button">Home</button>
        <App spaceId="spc_a" title="A" />
      </>,
    );
    const a = (await screen.findByTitle('Editor for A')) as HTMLIFrameElement;
    // You have used the window: the editor would get the keys once ready anyway.
    fireEvent.pointerDown(document.body);
    screen.getByRole('button', { name: 'Home' }).focus();
    a.focus();
    fireEvent.blur(window);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(document.activeElement).toBe(a);
  });

  it('counts a click into an editor on screen as using the window', async () => {
    withBridge(vi.fn(async (id: string) => opened(id)));
    render(<App spaceId="spc_a" title="A" />);
    const a = (await screen.findByTitle('Editor for A')) as HTMLIFrameElement;
    milestone(a, 'spc_a', 'restored');
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + SETTLE_MS + 1);
    try {
      a.focus();
      fireEvent.blur(window);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(document.activeElement).toBe(a);
      expect(windowUsed()).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  it('tells hidden frames to stop polling and the one on screen to catch up, once per change', async () => {
    withBridge(vi.fn(async (id: string) => opened(id)));
    const { rerender } = render(<App spaceId="spc_a" title="A" />);
    const a = (await screen.findByTitle('Editor for A')) as HTMLIFrameElement;
    milestone(a, 'spc_a', 'restored');
    rerender(<App spaceId="spc_b" title="B" />);
    const b = (await screen.findByTitle('Editor for B')) as HTMLIFrameElement;
    const toA = vi.spyOn(a.contentWindow!, 'postMessage');
    const toB = vi.spyOn(b.contentWindow!, 'postMessage');
    milestone(b, 'spc_b', 'restored');
    const said = (spy: typeof toA) =>
      spy.mock.calls
        .map((c) => c[0] as { event?: string; visible?: boolean })
        .filter((m) => m.event === 'visibility')
        .map((m) => m.visible);
    expect(said(toB)).toEqual([true]);
    rerender(<App spaceId="spc_a" title="A" />);
    rerender(<App spaceId="spc_a" title="A" />);
    expect(said(toA)).toEqual([true]);
    expect(said(toB)).toEqual([true, false]);
  });

  it('reconnects open frames when the editor server restarts on a new port', async () => {
    let generation = 1;
    const openEditor = vi.fn(async (id: string) => opened(id, generation));
    withBridge(openEditor);
    render(<App spaceId="spc_1" title="Fix login" />);
    const first = (await screen.findByTitle('Editor for Fix login')) as HTMLIFrameElement;
    milestone(first, 'spc_1', 'restored');

    act(() => followServer({ state: 'running', generation: 1, lastError: null }));
    expect(openEditor).toHaveBeenCalledTimes(1);

    generation = 2;
    act(() => followServer({ state: 'running', generation: 2, lastError: null }));
    expect(screen.getByRole('status').textContent).toBe('Reconnecting to the editor server…');
    // The same generation again doesn't reload twice.
    act(() => followServer({ state: 'running', generation: 2, lastError: null }));
    const second = (await screen.findByTitle('Editor for Fix login')) as HTMLIFrameElement;
    expect(second).not.toBe(first);
    expect(openEditor).toHaveBeenCalledTimes(2);
    milestone(second, 'spc_1', 'restored');
    expect(useEditorPool.getState().timings.at(-1)).toMatchObject({ kind: 'reconnect' });

    act(() => followServer({ state: 'stopped', generation: 0, lastError: null }));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('The editor server stopped.');
    await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(openEditor).toHaveBeenCalledTimes(3);
  });

  it('after background installs, reloads only the editors opened before them', async () => {
    // The first editor opens once the default theme has installed (revision 1): reloading it
    // then closed the files you had just opened.
    let revision = 1;
    const openEditor = vi.fn(async (id: string) => ({ ...opened(id), extensionsRevision: revision }));
    withBridge(openEditor);
    render(<App spaceId="spc_1" title="Fix login" />);
    const first = (await screen.findByTitle('Editor for Fix login')) as HTMLIFrameElement;
    milestone(first, 'spc_1', 'restored');
    act(() => useEditorPool.getState().reloadForExtensions(1));
    expect(openEditor).toHaveBeenCalledTimes(1);
    expect(frameFor('Fix login')).toBe(first);

    // An import installs two more while this editor is open: it loads again, once.
    revision = 3;
    act(() => useEditorPool.getState().reloadForExtensions(3));
    expect(openEditor).toHaveBeenCalledTimes(2);
    const second = (await screen.findByTitle('Editor for Fix login')) as HTMLIFrameElement;
    expect(second).not.toBe(first);
    milestone(second, 'spc_1', 'restored');
    act(() => useEditorPool.getState().reloadForExtensions(3));
    expect(openEditor).toHaveBeenCalledTimes(2);
  });

  it("doesn't reload the first editor when the default theme's install ends", async () => {
    const openEditor = vi.fn(async (id: string) => ({ ...opened(id), extensionsRevision: 1 }));
    // The status bar saw the theme installing, then the install done at revision 1.
    let status: object = {
      state: 'running',
      generation: 1,
      lastError: null,
      extensions: { total: 2, done: 1, current: 'zhuangtongfa.material-theme' },
      extensionsRevision: 0,
    };
    const query = vi.fn(async () => status);
    withBridge(openEditor, { query } as unknown as Partial<StruktBridge>);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<BackgroundInstalls />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect(screen.getByText(/Installing extensions 2 of 2/)).toBeTruthy();
      status = { state: 'running', generation: 1, lastError: null, extensions: null, extensionsRevision: 1 };
      render(<App spaceId="spc_1" title="Fix login" />);
      const first = (await screen.findByTitle('Editor for Fix login')) as HTMLIFrameElement;
      milestone(first, 'spc_1', 'restored');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_100);
      });
      expect(screen.queryByText(/Installing extensions/)).toBeNull();
      expect(openEditor).toHaveBeenCalledTimes(1);
      expect(frameFor('Fix login')).toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says how far the editor server download and start are', async () => {
    let finish: (o: OpenedEditor) => void = () => {};
    const status = {
      state: 'starting',
      generation: 0,
      lastError: null,
      install: { phase: 'downloading', percent: 42 },
    };
    withBridge(() => new Promise((r) => (finish = r)), {
      query: vi.fn(async () => status) as StruktBridge['query'],
    });
    render(<App spaceId="spc_1" title="Fix login" />);
    expect(await screen.findByText('Downloading the editor… 42%')).toBeTruthy();
    expect(startingText({ install: { phase: 'installing', percent: null } })).toBe('Installing the editor…');
    expect(startingText({ install: { phase: 'downloading', percent: null } })).toBe(
      'Downloading the editor…',
    );
    expect(startingText(null)).toBe('Starting the editor…');
    act(() => finish(opened('spc_1')));
  });

  it('shows what went wrong and tries again', async () => {
    const openEditor = vi
      .fn<StruktBridge['openEditor']>()
      .mockRejectedValueOnce(
        new Error("Error invoking remote method 'strukt:editor-open': Error: This space has no folder yet."),
      )
      .mockResolvedValueOnce(opened('spc_1'));
    withBridge(openEditor);
    render(<App spaceId="spc_1" title="Fix login" />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('This space has no folder yet.');
    expect(alert.textContent).not.toContain('invoking');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTitle('Editor for Fix login')).toBeTruthy();
    expect(openEditor).toHaveBeenCalledTimes(2);
  });

  it('reports an editor that fails while it boots', async () => {
    withBridge(vi.fn(async (id: string) => opened(id)));
    render(<App spaceId="spc_1" title="Fix login" />);
    const frame = (await screen.findByTitle('Editor for Fix login')) as HTMLIFrameElement;
    fromFrame(frame, {
      type: 'strukt-editor',
      spaceId: 'spc_1',
      milestone: 'error',
      at: 1,
      wall: 1,
      detail: 'boom',
    });
    expect(screen.getByRole('alert').textContent).toContain('boom');
  });

  it("answers the frame's strukt-vscode extension for its own space only", async () => {
    withBridge(vi.fn(async (id: string) => opened(id)));
    render(<App spaceId="spc_1" title="Fix login" />);
    const frame = (await screen.findByTitle('Editor for Fix login')) as HTMLIFrameElement;
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    const ask = { type: 'strukt-ext-request', id: 7, method: 'ai.draft', params: { text: 'Why this?' } };
    fromFrame(frame, ask, origin('spc_2'));
    fromFrame(frame, { ...ask, method: 'spaces.delete' });
    fromFrame(frame, ask);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith(
      { type: 'strukt-ext-response', id: 7, result: { drafted: true } },
      origin('spc_1'),
    );
    expect(useDrafts.getState().drafts.spc_1).toEqual({ text: 'Why this?', n: 1 });
  });

  it("drives the workbench's side views from Strukt's activity bar and follows its state", async () => {
    withBridge(vi.fn(async (id: string) => opened(id)));
    render(<App spaceId="spc_1" title="Fix login" />);
    const frame = (await screen.findByTitle('Editor for Fix login')) as HTMLIFrameElement;
    milestone(frame, 'spc_1', 'restored');
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(post).toHaveBeenCalledWith(
      { type: 'strukt-editor-command', command: 'workbench.view.search' },
      origin('spc_1'),
    );
    fromFrame(frame, {
      type: 'strukt-editor-state',
      view: 'workbench.view.search',
      cursor: { line: 9, column: 42 },
      language: 'typescriptreact',
      problems: { errors: 0, warnings: 2 },
    });
    expect(screen.getByRole('button', { name: 'Search' }).getAttribute('aria-pressed')).toBe('true');
    // Views only, like VS Code's activity bar: no Settings or toggle beside the app's sidebar.
    const bar = within(screen.getByRole('navigation', { name: 'Space views' })).getAllByRole('button');
    expect(bar.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Explorer',
      'Search',
      'Source control',
      'Extensions',
    ]);
    expect(screen.getByRole('button', { name: 'Search' }).getAttribute('title')).toBe('Hide Search');
    // A second click hides the side bar.
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(post).toHaveBeenLastCalledWith(
      { type: 'strukt-editor-command', command: 'workbench.action.closeSidebar' },
      origin('spc_1'),
    );
  });

  it("sends a push from the editor's Source Control to Strukt's own flow", async () => {
    const before = useWorkspace.getState().spaces;
    withBridge(vi.fn(async (id: string) => opened(id)));
    useWorkspace.setState({
      spaces: [{ id: 'spc_1', projectId: 'p', title: 'Fix login', status: 'idle', branch: 'fix-login' }],
    });
    // Only the frames: the Overview this opens is tested on its own.
    render(<EditorFrames />);
    act(() => useEditorPool.getState().show('spc_1', 'Fix login'));
    const frame = (await screen.findByTitle('Editor for Fix login')) as HTMLIFrameElement;
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    fromFrame(frame, { type: 'strukt-editor-hello', spaceId: 'spc_1' });
    // Source Control names the repository by the space's title and branch.
    expect(post.mock.calls[0]![0]).toMatchObject({ config: { title: 'Fix login', branch: 'fix-login' } });
    // Another page can't ask for it.
    fromFrame(frame, { type: SHIP_MESSAGE, command: 'git.push' }, origin('spc_2'));
    expect(useUi.getState().dialog).toBeNull();
    // No PR yet: Open a draft PR, with its checks and confirm.
    fromFrame(frame, { type: SHIP_MESSAGE, command: 'git.push' });
    expect(useUi.getState().dialog).toEqual({ kind: 'openPr', spaceId: 'spc_1' });
    act(() => useUi.getState().openDialog(null));
    // With a PR: the space's Overview, where it's updated.
    act(() =>
      useWorkspace.setState({
        spaces: [
          {
            id: 'spc_1',
            projectId: 'p',
            title: 'Fix login',
            status: 'review',
            branch: 'fix-login',
            engine: { pr: { key: '#12' } } as never,
          },
        ],
      }),
    );
    fromFrame(frame, { type: SHIP_MESSAGE, command: 'git.sync' });
    expect(useUi.getState().spaceOverview.spc_1).toBe(true);
    useWorkspace.setState({ spaces: before });
  });

  it('reads only well-formed editor state', () => {
    expect(
      parseEditorState({
        type: 'strukt-editor-state',
        view: '<b>',
        cursor: { line: 'x' },
        language: 'ts',
        problems: { errors: -1 },
      }),
    ).toEqual({
      view: null,
      cursor: null,
      language: 'ts',
      problems: { errors: 0, warnings: 0 },
    });
    expect(parseEditorState({ type: 'other' })).toBeUndefined();
  });

  it('warms the editor server once a space has a folder, so the first editor need not wait', async () => {
    const write = vi.fn(async (_method: string, _input: unknown) => ({ running: true }));
    withBridge(
      vi.fn(async (id: string) => opened(id)),
      { write } as unknown as Partial<StruktBridge>,
    );
    const before = useWorkspace.getState().spaces;
    render(<EditorFrames />);
    expect(write).not.toHaveBeenCalledWith('editor.warm', {});
    act(() =>
      useWorkspace.setState({
        spaces: [{ ...before[0]!, engine: { ...before[0]!.engine, worktreePath: '/code/fix' } }] as never,
      }),
    );
    expect(write).toHaveBeenCalledWith('editor.warm', {});
    act(() => useWorkspace.setState({ spaces: [...useWorkspace.getState().spaces] }));
    expect(write.mock.calls.filter(([m]) => m === 'editor.warm')).toHaveLength(1);
    useWorkspace.setState({ spaces: before });
  });

  it('keeps the same editor state object when a frame repeats itself, so nothing re-renders', () => {
    const state = {
      view: 'workbench.view.explorer',
      cursor: { line: 3, column: 1 },
      language: 'typescript',
      problems: { errors: 0, warnings: 1 },
    };
    const pool = useEditorPool.getState();
    pool.setEditorState('spc_1', state);
    const first = useEditorPool.getState().editorState;
    pool.setEditorState('spc_1', { ...state, cursor: { line: 3, column: 1 } });
    expect(useEditorPool.getState().editorState).toBe(first);
    expect(sameEditorState(state, { ...state, cursor: { line: 4, column: 1 } })).toBe(false);
    pool.setEditorState('spc_1', { ...state, cursor: { line: 4, column: 1 } });
    expect(useEditorPool.getState().editorState).not.toBe(first);
  });
});
