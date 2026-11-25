/**
 * The 12-column grid in Edit: drag a widget's grip to move it, its corner to resize it, or
 * use the arrow keys on either. Widgets draw as in view mode (UI kit), dashed, with links
 * turned off; the parent keeps the layout valid (nothing overlaps).
 */
import { type DashboardWidget, type WidgetResult } from '@strukt/shared/browser';
import { DashboardLinkContext, DashboardWidgetView } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { GripVertical, MoveDiagonal2 } from 'lucide-react';
import {
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import type { Box } from './editing';
import styles from './Dashboards.module.css';

export interface EditGridProps {
  widgets: readonly DashboardWidget[];
  results: Readonly<Record<string, WidgetResult | undefined>>;
  selected: string | null;
  onSelect: (id: string) => void;
  /** A new place or size; `done` is false while dragging (a preview) and true on drop or a key. */
  onPlace: (id: string, to: Partial<Box>, done: boolean) => void;
  /** Ends a drag that was let go of where it started. */
  onCancelDrag: () => void;
  /** What the widget's header shows before its grip (its servers). */
  badges?: (widget: DashboardWidget) => ReactNode;
}

const titleOf = (w: DashboardWidget) =>
  w.type === 'section' ? w.props.title : (w.props.label ?? (w.type === 'text' ? 'Text' : w.id));
const noLinks = () => {};

const STEP: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export function EditGrid({
  widgets,
  results,
  selected,
  onSelect,
  onPlace,
  onCancelDrag,
  badges,
}: EditGridProps) {
  const gridRef = useRef<HTMLDivElement>(null);

  const startDrag = (e: ReactPointerEvent<HTMLElement>, w: DashboardWidget, mode: 'move' | 'resize') => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    onSelect(w.id);
    const grid = gridRef.current;
    const cell = e.currentTarget.closest('[data-cell]');
    if (!grid || !cell) return;
    const g = grid.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 12;
    const colStep = (g.width + gap) / 12 || 1;
    const rowStep = (cell.getBoundingClientRect().height + gap) / w.h || 1;
    const sx = e.clientX;
    const sy = e.clientY;
    let last = '';
    const at = (ev: PointerEvent): Partial<Box> => {
      const dx = Math.round((ev.clientX - sx) / colStep);
      const dy = Math.round((ev.clientY - sy) / rowStep);
      return mode === 'move' ? { x: w.x + dx, y: w.y + dy } : { w: w.w + dx, h: w.h + dy };
    };
    const move = (ev: PointerEvent) => {
      const to = at(ev);
      const key = JSON.stringify(to);
      if (key === last) return;
      last = key;
      onPlace(w.id, to, false);
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      if (last) onPlace(w.id, at(ev), true);
      else onCancelDrag();
    };
    const cancel = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      onCancelDrag();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  };

  const keys = (e: KeyboardEvent, w: DashboardWidget, mode: 'move' | 'resize') => {
    const step = STEP[e.key];
    if (!step) return;
    e.preventDefault();
    const [dx, dy] = step;
    onPlace(w.id, mode === 'move' ? { x: w.x + dx, y: w.y + dy } : { w: w.w + dx, h: w.h + dy }, true);
  };

  return (
    <DashboardLinkContext.Provider value={noLinks}>
      <div ref={gridRef} className={styles.egrid} role="list" aria-label="Widgets">
        {widgets.map((w) => {
          const title = titleOf(w);
          const grip = (
            <button
              type="button"
              className={styles.grip}
              aria-label={`Move ${title}`}
              title="Drag to move. Arrow keys move it one step."
              onPointerDown={(e) => startDrag(e, w, 'move')}
              onKeyDown={(e) => keys(e, w, 'move')}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(w.id);
              }}
            >
              <GripVertical size={14} aria-hidden />
            </button>
          );
          return (
            <div
              key={w.id}
              role="listitem"
              data-cell=""
              data-widget-cell={w.id}
              className={clsx(styles.ecell, selected === w.id && styles.sel)}
              aria-current={selected === w.id ? 'true' : undefined}
              style={{ '--x': w.x + 1, '--y': w.y + 1, '--w': w.w, '--h': w.h } as CSSProperties}
              onClick={() => onSelect(w.id)}
            >
              <DashboardWidgetView
                widget={w}
                result={results[w.id]}
                aside={
                  w.type === 'section' ? undefined : (
                    <>
                      {badges?.(w)}
                      {grip}
                    </>
                  )
                }
                className={styles.ew}
              />
              {w.type === 'section' ? <span className={styles.sgrip}>{grip}</span> : null}
              <button
                type="button"
                className={styles.rs}
                aria-label={`Resize ${title}`}
                title="Drag to resize. Arrow keys change its width and height."
                onPointerDown={(e) => startDrag(e, w, 'resize')}
                onKeyDown={(e) => keys(e, w, 'resize')}
                onClick={(e) => e.stopPropagation()}
              >
                <MoveDiagonal2 size={13} aria-hidden />
              </button>
            </div>
          );
        })}
      </div>
    </DashboardLinkContext.Provider>
  );
}
