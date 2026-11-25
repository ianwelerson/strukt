import { clsx } from 'clsx';
import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useUi } from '../store';
import styles from './Sash.module.css';

/** A panel the sash sizes: its default, smallest and largest width. */
export interface PanelSize {
  /** Remembered per space under this key ("space:<id>:left"). */
  id: string;
  initial: number;
  min: number;
  max: number;
}

/** The space's right panel (AI in Editor mode, Changes in AI mode). */
export const RIGHT_PANEL = { initial: 400, min: 300, max: 760 };

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)));

/** The width a panel has now: what you dragged it to in this space, else its default. */
export function usePanelWidth(size: PanelSize): number {
  const saved = useUi((s) => s.panelWidths[size.id]);
  return saved === undefined ? size.initial : clamp(saved, size.min, size.max);
}

/**
 * The workbench's sash: a thin strip on a panel's edge. Drag it to size the panel (the editor
 * keeps the rest), double-click it to go back to the default width, or focus it and use the
 * arrow keys. The width is remembered for the space. It shows the theme's focus color on hover
 * and while dragging, like the workbench's own sashes.
 */
export function Sash({
  size,
  edge,
  label,
}: {
  size: PanelSize;
  /**
   * Which side of the panel the sash sits on: dragging toward the panel shrinks it. A `top`
   * sash sizes a panel's height (the terminal dock).
   */
  edge: 'left' | 'right' | 'top';
  label: string;
}) {
  const width = usePanelWidth(size);
  const set = useUi((s) => s.setPanelWidth);
  const [dragging, setDragging] = useState(false);
  const put = (w: number) => set(size.id, clamp(w, size.min, size.max));
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const from = { x: e.clientX, y: e.clientY, width };
    setDragging(true);
    // The editor is an iframe: while dragging, frames stop taking the pointer (moves over them
    // would go to their own document), and the window follows the drag.
    const resizing = edge === 'top' ? styles.resizingRows! : styles.resizing!;
    document.documentElement.classList.add(resizing);
    const move = (ev: globalThis.PointerEvent) => {
      if (edge === 'top') return put(from.width - (ev.clientY - from.y));
      const dx = ev.clientX - from.x;
      put(from.width + (edge === 'right' ? dx : -dx));
    };
    const up = () => {
      setDragging(false);
      document.documentElement.classList.remove(resizing);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 50 : 10;
    const grow = edge === 'top' ? 'ArrowUp' : edge === 'right' ? 'ArrowRight' : 'ArrowLeft';
    const shrink = edge === 'top' ? 'ArrowDown' : edge === 'right' ? 'ArrowLeft' : 'ArrowRight';
    if (e.key === grow) put(width + step);
    else if (e.key === shrink) put(width - step);
    else if (e.key === 'Home') put(size.min);
    else if (e.key === 'End') put(size.max);
    else if (e.key === 'Enter') put(size.initial);
    else return;
    e.preventDefault();
  };
  return (
    <div
      role="separator"
      aria-orientation={edge === 'top' ? 'horizontal' : 'vertical'}
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={size.min}
      aria-valuemax={size.max}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      className={clsx(styles.sash, styles[edge], dragging && styles.active)}
      onPointerDown={onPointerDown}
      onDoubleClick={() => set(size.id, undefined)}
      onKeyDown={onKeyDown}
    />
  );
}
