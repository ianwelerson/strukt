import { Button, FloatingNotice } from '@strukt/ui-kit';
import { useEffect, useRef, useState } from 'react';
import { useWorkspace } from '../data/workspace';
import { ActivityBar } from '../editor/ActivityBar';
import { useEditorPool, type FrameReason } from '../editor/pool';
import styles from '../shell/Shell.module.css';

/** What the slot says while a frame loads again: floating over the editor, as in the mock. */
const RELOADING: Record<Exclude<FrameReason, 'start'>, string> = {
  wake: 'Waking language servers…',
  reconnect: 'Reconnecting to the editor server…',
};

/** How often the slot asks how far the editor server's download or start is. */
export const PROGRESS_POLL_MS = 400;

interface ServerProgress {
  install: { phase: 'downloading' | 'installing'; percent: number | null } | null;
}

/** "Downloading the editor… 42%", "Installing the editor…" or "Starting the editor…". */
export function startingText(progress: ServerProgress | null): string {
  const install = progress?.install;
  if (install?.phase === 'downloading')
    return install.percent === null
      ? 'Downloading the editor…'
      : `Downloading the editor… ${install.percent}%`;
  if (install?.phase === 'installing') return 'Installing the editor…';
  return 'Starting the editor…';
}

/** While the editor opens, follows the editor server's download and install. */
function useServerProgress(watch: boolean): ServerProgress | null {
  const [progress, setProgress] = useState<ServerProgress | null>(null);
  useEffect(() => {
    const api = window.strukt;
    if (!watch || !api) return;
    let live = true;
    const read = () =>
      api
        .query<ServerProgress>('editor.status')
        .then((s) => live && setProgress(s))
        .catch(() => undefined);
    void read();
    const timer = setInterval(read, PROGRESS_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
      setProgress(null);
    };
  }, [watch]);
  return progress;
}

/**
 * Where a space's VS Code workbench shows. The frame itself lives in the editor pool
 * (`EditorFrames`) and is laid over this slot, so it stays loaded while you are elsewhere.
 * See docs/decisions/0004-editor-frame.md.
 */
export function EditorPane({ spaceId, title }: { spaceId: string; title: string }) {
  const bridge = typeof window !== 'undefined' ? window.strukt : undefined;
  const source = useWorkspace((s) => s.source);
  const live = !!bridge && source === 'engine';
  const frame = useEditorPool((s) => s.frames[spaceId]);
  const slot = useRef<HTMLDivElement>(null);
  const starting =
    live &&
    (!frame || ((frame.status === 'opening' || frame.status === 'booting') && frame.reason === 'start'));
  const progress = useServerProgress(starting);

  useEffect(() => {
    if (!live) return;
    const pool = useEditorPool.getState();
    pool.show(spaceId, title);
    const el = slot.current;
    const measure = () => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      // Whole pixels: a frame placed between pixels blurs its text and moves every line in it by
      // one, so its dividers no longer meet the app's.
      const left = Math.round(r.left);
      const top = Math.round(r.top);
      pool.setRect({ top, left, width: Math.round(r.right) - left, height: Math.round(r.bottom) - top });
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : undefined;
    if (el) observer?.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      useEditorPool.getState().hide(spaceId);
    };
  }, [live, spaceId, title]);

  if (!live) {
    return (
      <div className={styles.empty}>
        <h2>The editor opens in the Strukt app</h2>
        <p>Open this space in the app, connected to its engine, to edit it in VS Code&apos;s workbench.</p>
      </div>
    );
  }
  const retry = () => useEditorPool.getState().retry(spaceId);
  let notice = null;
  const loading = !frame || frame.status === 'opening' || frame.status === 'booting';
  if (loading && frame && frame.reason !== 'start') {
    notice = <FloatingNotice busy>{RELOADING[frame.reason]}</FloatingNotice>;
  } else if (loading) {
    notice = <FloatingNotice busy>{startingText(progress)}</FloatingNotice>;
  } else if (frame.status === 'error') {
    notice = (
      <div className={styles.empty} role="alert">
        <h2>The editor didn&apos;t open</h2>
        <p>{frame.message}</p>
        <div className={styles.emptyActions}>
          <Button onClick={retry}>Try again</Button>
        </div>
      </div>
    );
  } else if (frame.status === 'disconnected') {
    notice = (
      <div className={styles.empty} role="alert">
        <h2>The editor is disconnected</h2>
        <p>{frame.message}</p>
        <div className={styles.emptyActions}>
          <Button onClick={retry}>Reconnect</Button>
        </div>
      </div>
    );
  }
  return (
    <div className={styles.editorWithBar}>
      <ActivityBar spaceId={spaceId} />
      <div
        ref={slot}
        className={styles.editorSlot}
        data-testid="editor-slot"
        data-state={frame?.status ?? 'opening'}
      >
        {notice}
      </div>
    </div>
  );
}
