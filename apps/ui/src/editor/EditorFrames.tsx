import { useEffect, useRef } from 'react';
import { applyEditorTheme, parseThemeMessage, savedEditorTheme, themeTypeOf } from '../editorTheme';
import { useWorkspace } from '../data/workspace';
import { showSpaceTerminal } from '../terminal/terminals';
import { useUi } from '../store';
import styles from '../shell/Shell.module.css';
import { EXT_EVENT, parseExtRequest } from '@strukt/strukt-vscode/protocol';
import {
  parseUserFileMessage,
  parseUserSnippetMessage,
  TERMINAL_MESSAGE,
  USER_FILE_MESSAGE,
  type UserFileMessage,
  type UserSnippetMessage,
} from '@strukt/editor/workbench';
import { respond } from './extChannel';
import { parseEditorContext, reportEditorContext } from './editorContext';
import { EditorNotices, parseEditorNotice, useEditorNotices } from './EditorNotices';
import { frameVisible, parseEditorState, useEditorPool, type Milestone } from './pool';

/** How often the app checks the editor server while frames are open. */
export const STATUS_POLL_MS = 5_000;
/** How often the app tells the engine an editor is still open (its idle stop is 10 minutes). */
export const TOUCH_MS = 60_000;

const MILESTONES = new Set<Milestone>(['script', 'initialized', 'restored', 'eventually', 'shown', 'error']);

/** `strukt-editor://<host>` for a frame URL: the only origin its config is posted to. */
export function frameTargetOrigin(url: string): string | undefined {
  const match = /^strukt-editor:\/\/([a-z2-7]{1,63}(?:\.[a-z2-7]{1,63})*)\//.exec(url);
  return match ? `strukt-editor://${match[1]}` : undefined;
}

/** Loaded frames' windows, so the app can tell a space's editor that something changed. */
const frameWindows = new Map<string, HTMLIFrameElement>();

/** Tells a space's strukt-vscode extension that the AI changes moved (Keep or Revert elsewhere). */
export function notifyChanges(spaceId: string): void {
  const el = frameWindows.get(spaceId);
  const frame = useEditorPool.getState().frames[spaceId];
  const target = frame?.opened ? frameTargetOrigin(frame.opened.url) : undefined;
  if (el?.contentWindow && target)
    el.contentWindow.postMessage({ type: EXT_EVENT, event: 'changes' }, target);
}

/** Runs one of the frame's allowed workbench commands (see apps/editor-frame/src/host.ts). */
export function sendHostCommand(spaceId: string, command: string, args?: unknown[]): void {
  const el = frameWindows.get(spaceId);
  const frame = useEditorPool.getState().frames[spaceId];
  const target = frame?.opened ? frameTargetOrigin(frame.opened.url) : undefined;
  if (el?.contentWindow && target)
    el.contentWindow.postMessage(
      { type: 'strukt-editor-command', command, ...(args ? { args } : {}) },
      target,
    );
}

/** True while focus is in a text field of the shell (the AI composer, a dialog's input). */
export function typingInShell(): boolean {
  const el = typeof document !== 'undefined' ? document.activeElement : null;
  if (!el || el === document.body || el.tagName === 'IFRAME') return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || (el as HTMLElement).isContentEditable;
}

/**
 * Whether you have used the window since it opened: a click or key in the shell, or a click
 * straight into an editor that is on screen. Until then (the app just opened on a space) the keys
 * stay with the shell, so ⌘K and the other shortcuts work: inside the editor ⌘K starts one of its
 * own chords. The browser's `userActivation` can't tell: code run from DevTools, as the e2e tests
 * do, counts as a gesture there.
 */
let used = false;
const USE_EVENTS = ['pointerdown', 'keydown'] as const;
function markUsed(): void {
  used = true;
  for (const type of USE_EVENTS) window.removeEventListener(type, markUsed, true);
}
function watchUse(): void {
  if (typeof window === 'undefined' || used) return;
  for (const type of USE_EVENTS) window.addEventListener(type, markUsed, true);
}
watchUse();

/** True once you have used the window (see `used`). */
export function windowUsed(): boolean {
  return used;
}

/** As if the window just opened: for tests. */
export function resetWindowUsed(): void {
  if (typeof window !== 'undefined') markUsed();
  used = false;
  watchUse();
}

/**
 * An editor focuses itself as it loads and once more as it restores. For this long after it
 * comes on screen without the keys, a focus the shell didn't give it is taken back.
 */
export const SETTLE_MS = 1_000;

/** Files asked for while a space's editor was still loading, opened once it is ready. */
const pendingOpen = new Map<string, unknown[]>();

/**
 * Opens a file of the space (`src/price.ts`, relative to its folder) in its editor: now when
 * the editor is ready, else as soon as it is. The AI tab's "Open in editor" uses it, so the
 * editor comes up on the file you were looking at. With `line`, the cursor goes to that line
 * (a review comment's).
 */
export function openInEditor(spaceId: string, path: string, line?: number): void {
  const folder = useWorkspace.getState().spaces.find((s) => s.id === spaceId)?.engine?.worktreePath;
  if (!folder || path.split('/').some((p) => p === '..')) return;
  const full = `${folder.replace(/\/$/, '')}/${path.replace(/^\//, '')}`;
  const args = line && line > 0 ? [full, Math.floor(line)] : [full];
  const frame = useEditorPool.getState().frames[spaceId];
  if (frame?.status === 'ready' && frameWindows.has(spaceId)) sendHostCommand(spaceId, 'vscode.open', args);
  else pendingOpen.set(spaceId, args);
}

function flushOpen(spaceId: string): void {
  const args = pendingOpen.get(spaceId);
  if (!args) return;
  pendingOpen.delete(spaceId);
  sendHostCommand(spaceId, 'vscode.open', args);
}

/**
 * You changed settings or keybindings in one space's editor: they stay that space's own
 * (ADR 0012), on top of its project's and the app's, except the theme, which is the app's. Other spaces keep theirs; promoting a value
 * to the project or the app (Settings, or the space's panel) refreshes the open editors.
 */
export function shareUserFile(fromSpace: string, message: UserFileMessage): void {
  void window.strukt
    ?.write<{ themeChanged?: boolean }>('editor.saveUserData', {
      file: message.file,
      content: message.content,
      spaceId: fromSpace,
    })
    // A theme picked in one editor is the theme for the app and every space (ADR 0036).
    .then((saved) => (saved?.themeChanged ? refreshEditorFrames() : undefined))
    .catch((error: unknown) => console.warn('[strukt] editor settings not saved:', error));
  const frame = useEditorPool.getState().frames[fromSpace];
  if (frame?.opened?.config.userData)
    frame.opened.config.userData = { ...frame.opened.config.userData, [message.file]: message.content };
}

/**
 * Editor settings changed at the app or a project: every open editor gets its own merged files
 * again (the app's, its project's and its own), without echoing them back.
 */
export async function refreshEditorFrames(): Promise<void> {
  const pool = useEditorPool.getState();
  for (const [spaceId, el] of frameWindows) {
    const frame = pool.frames[spaceId];
    const target = frame?.opened ? frameTargetOrigin(frame.opened.url) : undefined;
    const data = await window.strukt
      ?.query<{ settings: string; keybindings: string; snippets: Record<string, string> }>(
        'editor.userData',
        {
          spaceId,
        },
      )
      .catch(() => undefined);
    if (!data) continue;
    for (const file of ['settings', 'keybindings'] as const) {
      const message: UserFileMessage = { type: USER_FILE_MESSAGE, file, content: data[file] };
      if (el.contentWindow && target) el.contentWindow.postMessage(message, target);
    }
    if (frame?.opened?.config.userData)
      frame.opened.config.userData = { ...frame.opened.config.userData, ...data };
  }
}

/**
 * You made, changed or deleted a snippet file in one space's editor: keep it for every space
 * and pass it to the other loaded frames.
 */
export function shareSnippet(fromSpace: string, message: UserSnippetMessage): void {
  void window.strukt
    ?.write('editor.saveSnippet', { name: message.name, content: message.content })
    .catch((error: unknown) => console.warn('[strukt] snippet not saved:', error));
  const pool = useEditorPool.getState();
  for (const [spaceId, el] of frameWindows) {
    if (spaceId === fromSpace) continue;
    const frame = pool.frames[spaceId];
    const target = frame?.opened ? frameTargetOrigin(frame.opened.url) : undefined;
    if (el.contentWindow && target) el.contentWindow.postMessage(message, target);
    // A frame that hasn't started yet gets it with its config.
    const data = frame?.opened?.config.userData;
    if (data) {
      const { [message.name]: _old, ...rest } = data.snippets;
      frame.opened!.config.userData = {
        ...data,
        snippets: message.content === null ? rest : { ...rest, [message.name]: message.content },
      };
    }
  }
}

/** What the workbench's Source Control sends when you push, publish or sync. */
export const SHIP_MESSAGE = 'strukt-editor-ship';

/**
 * You pushed from the workbench's Source Control. The branch goes out the way Strukt sends
 * it everywhere else: Open a draft PR (checks, push, PR, with its confirm) when the space has
 * no PR, else the space's Overview, where the PR is updated.
 */
export function shipFromEditor(spaceId: string): void {
  const space = useWorkspace.getState().spaces.find((s) => s.id === spaceId);
  const ui = useUi.getState();
  if (space?.engine?.pr) ui.setOverview(spaceId, true);
  else ui.openDialog({ kind: 'openPr', spaceId });
}

export interface ServerStatus {
  state: 'stopped' | 'starting' | 'running' | 'restarting' | 'failed';
  generation: number;
  lastError: string | null;
  stoppedBecause?: 'idle' | null;
}

/**
 * Follows the editor server: a new generation (it restarted on a new port with a new token)
 * reloads every frame against it; a stopped or failed server leaves them disconnected.
 */
export function followServer(status: ServerStatus): void {
  const pool = useEditorPool.getState();
  if (pool.generation === null) return;
  if (status.state === 'running') {
    if (status.generation !== pool.generation) pool.reconnectAll(status.generation);
  } else if (status.state === 'stopped' || status.state === 'failed') {
    pool.disconnectAll(
      status.state === 'failed' && status.lastError ? status.lastError : 'The editor server stopped.',
    );
  }
}

/**
 * Every warm editor frame, laid over the editor slot of the space on screen. Frames live here,
 * not in the space view, so switching spaces or modes never reloads one: the others are only
 * hidden. Rendered first in the app so menus, dialogs and the peek sidebar draw over it.
 */
export function EditorFrames() {
  const order = useEditorPool((s) => s.order);
  const frames = useEditorPool((s) => s.frames);
  const active = useEditorPool((s) => s.active);
  const rect = useEditorPool((s) => s.rect);
  const timings = useEditorPool((s) => s.timings);
  const live = useWorkspace((s) => s.source === 'engine');
  const refs = useRef(new Map<string, HTMLIFrameElement>());
  /**
   * When each space's editor last came on screen ready and whether the shell gave it the keys
   * then; and whether the shell is focusing one right now.
   */
  const shown = useRef(new Map<string, { at: number; keys: boolean }>());
  const giving = useRef(false);
  const holder = useRef<HTMLDivElement>(null);

  // An editor that takes the focus by itself while it loads gives it back to where it was in the
  // shell: the composer you're typing in, or the window, so ⌘K still opens the switcher. A click
  // into an editor that is on screen counts as using the window.
  useEffect(() => {
    // Weakly: a field that left the page (the switcher's, once it closes) must not keep its tree.
    let lastInShell: WeakRef<HTMLElement> | null = null;
    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && e.target.tagName !== 'IFRAME')
        lastInShell = new WeakRef(e.target);
    };
    const onBlur = () => {
      const el = document.activeElement;
      if (giving.current || !(el instanceof HTMLIFrameElement)) return;
      const id = el.dataset.space;
      if (!id) return;
      // Loading out of sight, or just shown (before or after the shell decided about the keys).
      const last = shown.current.get(id);
      const ready = useEditorPool.getState().frames[id]?.status === 'ready';
      const settling =
        el.dataset.state !== 'active' ||
        (ready && (!last || (!last.keys && Date.now() - last.at < SETTLE_MS)));
      if (!settling) return markUsed();
      // Back to the text field you were typing in; else, before you have used the window, to the
      // shell itself. Otherwise the editor keeps them, as it would get them once ready. (Blurring
      // the frame leaves the keys inside it, and a button given the focus shows its tooltip.)
      const inShell = lastInShell?.deref();
      const typing =
        inShell?.isConnected &&
        (inShell.tagName === 'INPUT' || inShell.tagName === 'TEXTAREA' || inShell.isContentEditable);
      const back = typing ? inShell : windowUsed() ? null : holder.current;
      if (!back) return;
      setTimeout(() => {
        if (document.activeElement === el) back.focus({ preventScroll: true });
      }, 0);
    };
    window.addEventListener('focusin', onFocusIn, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('focusin', onFocusIn, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Messages from frames: the hello (answered with the connection), milestones and the theme.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!event.origin.startsWith('strukt-editor://')) return;
      const pool = useEditorPool.getState();
      const spaceId = [...refs.current].find(([, el]) => el.contentWindow === event.source)?.[0];
      if (!spaceId) return;
      const frame = pool.frames[spaceId];
      const data = event.data as Record<string, unknown> | null;
      if (!frame || typeof data !== 'object' || data === null) return;
      if (data.type === 'strukt-editor-hello') {
        const target = frame.opened ? frameTargetOrigin(frame.opened.url) : undefined;
        if (!frame.opened || !target || event.origin !== target) return;
        // Posted to the frame's own origin only: no other page can read the token.
        // With the app's background, so the frame paints it before the workbench (no flash).
        const background = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
        const hex = /^#[0-9a-f]{6}$/i.test(background);
        // No editor has shared a theme yet: start in the app's own (dark or light) colors.
        const initialTheme =
          savedEditorTheme() ?? (hex ? { type: themeTypeOf(background), colors: {} } : undefined);
        // Source Control names the space's repository by its title.
        const space = useWorkspace.getState().spaces.find((s) => s.id === spaceId);
        (event.source as Window).postMessage(
          {
            type: 'strukt-editor-config',
            config: {
              ...frame.opened.config,
              ...(hex ? { background } : {}),
              // The workbench starts in the app's theme until its own loads (no light flash).
              ...(initialTheme ? { initialTheme } : {}),
              title: space?.title ?? frame.title,
              ...(space?.branch ? { branch: space.branch } : {}),
            },
          },
          target,
        );
        return;
      }
      // The strukt-vscode extension asks for something; answer to the frame's origin only.
      const request = parseExtRequest(data);
      if (request) {
        const target = frame.opened ? frameTargetOrigin(frame.opened.url) : undefined;
        if (!target || event.origin !== target) return;
        const source = event.source as Window;
        void respond(spaceId, request).then((response) => source.postMessage(response, target));
        return;
      }
      if (data.type === 'strukt-editor') {
        const milestone = data.milestone as Milestone;
        if (!MILESTONES.has(milestone)) return;
        pool.milestone(spaceId, milestone, typeof data.detail === 'string' ? data.detail : undefined);
        if (milestone === 'restored') flushOpen(spaceId);
        return;
      }
      // The workbench's own terminal commands (⌃`, Terminal › New Terminal): the space's dock
      // takes them, so a space has one set of terminals (ADR 0064).
      if (data.type === TERMINAL_MESSAGE) {
        const target = frame.opened ? frameTargetOrigin(frame.opened.url) : undefined;
        if (target && event.origin === target) void showSpaceTerminal(spaceId);
        return;
      }
      // A push from the workbench's Source Control: Strukt's own flow and confirms take it.
      if (data.type === SHIP_MESSAGE) {
        const target = frame.opened ? frameTargetOrigin(frame.opened.url) : undefined;
        if (target && event.origin === target) shipFromEditor(spaceId);
        return;
      }
      const userFile = parseUserFileMessage(data);
      if (userFile) {
        const target = frame.opened ? frameTargetOrigin(frame.opened.url) : undefined;
        if (target && event.origin === target) shareUserFile(spaceId, userFile);
        return;
      }
      const snippet = parseUserSnippetMessage(data);
      if (snippet) {
        const target = frame.opened ? frameTargetOrigin(frame.opened.url) : undefined;
        if (target && event.origin === target) shareSnippet(spaceId, snippet);
        return;
      }
      // The workbench's notifications, shown as Strukt's notices (its own toasts are hidden).
      const notice = parseEditorNotice(data);
      if (notice) {
        useEditorNotices.getState().receive(spaceId, notice);
        return;
      }
      // What the space's agent may know about your editor (editor_context).
      const context = parseEditorContext(data);
      if (context) {
        const target = frame.opened ? frameTargetOrigin(frame.opened.url) : undefined;
        if (target && event.origin === target) reportEditorContext(spaceId, context);
        return;
      }
      // The theme bridge: the editor on screen drives the app's colors.
      const state = parseEditorState(data);
      if (state) {
        pool.setEditorState(spaceId, state);
        return;
      }
      const theme = parseThemeMessage(data);
      if (theme && (pool.active === spaceId || pool.active === null)) applyEditorTheme(theme);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // A warm frame coming on screen: tell it, so it reports when it painted (the switch time).
  const activeReady = active ? frames[active]?.status === 'ready' : false;
  useEffect(() => {
    if (!active || !activeReady) return;
    const el = refs.current.get(active);
    const target = el && frames[active]?.opened ? frameTargetOrigin(frames[active].opened.url) : undefined;
    if (el?.contentWindow && target) {
      el.contentWindow.postMessage({ type: 'strukt-editor-shown' }, target);
      // Keys go to the editor you came to, unless you're typing somewhere in the shell or the app
      // just opened on this space (you haven't used the window yet).
      const keys = !typingInShell() && windowUsed();
      shown.current.set(active, { at: Date.now(), keys });
      if (keys) {
        giving.current = true;
        el.focus({ preventScroll: true });
        giving.current = false;
        el.contentWindow.postMessage(
          { type: 'strukt-editor-command', command: 'workbench.action.focusActiveEditorGroup' },
          target,
        );
      }
    }
    // Only when the active frame changes or becomes ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, activeReady]);

  // Tell each loaded frame's extension whether it is on screen: hidden ones (warm, behind
  // another space) stop polling Strukt, so they take no time from the editor you're in.
  const told = useRef(new Map<string, boolean>());
  useEffect(() => {
    // Forget frames that slept or reloaded: one key per load would pile up over a long session.
    const loaded = new Set([...refs.current.keys()].map((id) => `${id}:${frames[id]?.attempt}`));
    for (const key of told.current.keys()) if (!loaded.has(key)) told.current.delete(key);
    for (const [id, el] of refs.current) {
      const frame = frames[id];
      const target =
        frame?.status === 'ready' && frame.opened ? frameTargetOrigin(frame.opened.url) : undefined;
      if (!el.contentWindow || !target) continue;
      const visible = id === active;
      if (told.current.get(`${id}:${frame!.attempt}`) === visible) continue;
      told.current.set(`${id}:${frame!.attempt}`, visible);
      el.contentWindow.postMessage({ type: EXT_EVENT, event: 'visibility', visible }, target);
    }
  }, [active, frames]);

  // Start the editor server as soon as the app is connected and some space has a folder, so
  // the first editor you open doesn't wait for it (about 1.5 s). The engine stops it again
  // after 10 idle minutes. Not while memory is tight, and not for spaces whose editor is off.
  const hasFolder = useWorkspace((s) => s.spaces.some((x) => !!x.engine?.worktreePath && !x.editorOff));
  const tight = useEditorPool((s) => s.tight);
  const warmed = useRef(false);
  useEffect(() => {
    const api = window.strukt;
    if (!live || !api || !hasFolder || tight || warmed.current) return;
    warmed.current = true;
    void api.write('editor.warm', {}).catch(() => {
      warmed.current = false;
    });
  }, [live, hasFolder, tight]);

  // While frames are open: follow the editor server (a restart means new port and token) and
  // keep it from its idle stop.
  const open = order.length > 0;
  useEffect(() => {
    const api = window.strukt;
    if (!open || !live || !api) return;
    let stopped = false;
    const check = async () => {
      try {
        const status = await api.query<ServerStatus>('editor.status');
        if (!stopped) followServer(status);
      } catch {
        // The engine is away; the next check tries again.
      }
    };
    const touch = () => void api.write('editor.touch', {}).catch(() => undefined);
    touch();
    const poll = setInterval(() => void check(), STATUS_POLL_MS);
    const keep = setInterval(touch, TOUCH_MS);
    return () => {
      stopped = true;
      clearInterval(poll);
      clearInterval(keep);
    };
  }, [open, live]);

  return (
    <div
      ref={holder}
      tabIndex={-1}
      className={styles.editorFrames}
      data-testid="editor-frames"
      // The latest switch and load times, for diagnostics and the e2e measurements.
      data-timings={JSON.stringify(timings.slice(-10))}
    >
      {/*
       * In a fixed order (by space), never most recent first: moving an iframe in the DOM
       * reloads it, so reordering on every switch rebooted a warm editor and its extension host.
       */}
      {[...order].sort().map((id) => {
        const frame = frames[id];
        if (!frame?.opened) return null;
        const visible = frameVisible(frame, active);
        return (
          <iframe
            key={`${id}:${frame.attempt}`}
            ref={(el) => {
              if (el) {
                refs.current.set(id, el);
                frameWindows.set(id, el);
              } else {
                refs.current.delete(id);
                frameWindows.delete(id);
              }
            }}
            className={styles.editorFrame}
            data-space={id}
            data-state={visible ? 'active' : 'warm'}
            title={`Editor for ${frame.title}`}
            src={frame.opened.url}
            style={frameStyle(rect, visible, id === active)}
            aria-hidden={!visible}
            tabIndex={visible ? 0 : -1}
            // Paste and copy in the editor; everything else stays denied by the app.
            allow="clipboard-read; clipboard-write"
            // No top navigation; popups are caught by the app and opened in your browser.
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
          />
        );
      })}
      <EditorNotices send={sendToFrame} />
    </div>
  );
}

/** Posts a message to a space's frame, at its own origin only. */
function sendToFrame(spaceId: string, message: unknown): void {
  const el = frameWindows.get(spaceId);
  const frame = useEditorPool.getState().frames[spaceId];
  const target = frame?.opened ? frameTargetOrigin(frame.opened.url) : undefined;
  if (el?.contentWindow && target) el.contentWindow.postMessage(message, target);
}

/**
 * Warm frames keep the slot's size while hidden, so showing one never needs a relayout. The
 * frame of the space on screen, while it loads behind its notice, is transparent rather than
 * hidden: a hidden cross-process frame stops drawing, and when shown its first frame came up
 * light gray for one paint (a flash). Transparent, it has drawn by the time it shows.
 */
export function frameStyle(
  box: { top: number; left: number; width: number; height: number } | null,
  visible: boolean,
  onScreen = false,
) {
  return {
    top: box?.top ?? 0,
    left: box?.left ?? 0,
    width: box?.width ?? 800,
    height: box?.height ?? 600,
    visibility: visible || onScreen ? ('visible' as const) : ('hidden' as const),
    opacity: visible ? 1 : 0,
  };
}
