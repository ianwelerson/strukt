import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import styles from './PanelSheet.module.css';

const TABBABLE =
  'button:not([disabled]), a[href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * A space's side panel in a window under 1,180 px (Window v3, ADR 0069): a modal sheet over the
 * content with a scrim. Focus moves in and stays, Esc or a click on the scrim closes it, and
 * focus goes back to the panel toggle. It stops above the composer, so the composer is never under it.
 */
export function PanelSheet({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const sheet = useRef<HTMLDivElement>(null);
  const [clear, setClear] = useState(0);
  // Stop above the composer in the content beside it.
  useLayoutEffect(() => {
    const own = sheet.current;
    const host = own?.parentElement;
    // The content's composer, not the one in the panel's own chat.
    const composer = [...(host?.querySelectorAll<HTMLElement>('[data-composer]') ?? [])].find(
      (c) => !own?.contains(c),
    );
    if (!composer) return;
    const measure = () => setClear(composer.getBoundingClientRect().height);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(composer);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = sheet.current;
    const before = document.activeElement as HTMLElement | null;
    el?.querySelector<HTMLElement>(TABBABLE)?.focus();
    return () => {
      const toggle = document.querySelector<HTMLElement>('[data-panel-toggle]');
      (toggle ?? before)?.focus?.();
    };
  }, []);
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = [...(sheet.current?.querySelectorAll<HTMLElement>(TABBABLE) ?? [])];
    if (!items.length) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  return (
    <>
      <div className={styles.scrim} style={{ bottom: clear }} onClick={onClose} data-testid="sheet-scrim" />
      <div
        ref={sheet}
        className={styles.sheet}
        style={{ bottom: clear }}
        role="dialog"
        aria-modal="true"
        aria-label="Side panel"
        data-area="panel"
        // A click on the sheet's empty space keeps focus in it, so Esc still closes it.
        tabIndex={-1}
        onKeyDown={onKey}
      >
        {children}
      </div>
    </>
  );
}
