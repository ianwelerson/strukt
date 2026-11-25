import { Button, Dialog, IconButton } from '@strukt/ui-kit';
import { ChevronDown, Plus, SquareTerminal } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Tab } from '../ai/AskTabs';
import ai from '../ai/Ai.module.css';
import { Sash, usePanelWidth } from '../editor/Sash';
import { useUi } from '../store';
import styles from './Terminal.module.css';
import { TerminalView } from './TerminalView';
import { closeSpaceTerminal, openSpaceTerminal, useSpaceTerminals, type TerminalItem } from './terminals';

/** The dock's height: what you dragged it to in this space, else its default. */
export const TERMINAL_DOCK = { initial: 260, min: 120, max: 720 };

/**
 * The space's terminal dock (ADR 0064): your shells in the space's folder on its branch, with
 * its port, under Overview, AI and Editor alike. Hiding it leaves them running. Closing a
 * terminal with something running in it asks first, since that stops it.
 */
export function TerminalDock({ spaceId }: { spaceId: string }) {
  const size = { id: `${spaceId}:terminal`, ...TERMINAL_DOCK };
  const height = usePanelWidth(size);
  const tab = useUi((s) => s.terminalTab[spaceId]);
  const { items, reload } = useSpaceTerminals(spaceId, true);
  const [asking, setAsking] = useState<TerminalItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const starting = useRef(false);

  const had = useRef(false);
  // An open dock always has a terminal: the first one starts by itself. When the last one ends
  // (you typed exit), the dock goes away instead.
  useEffect(() => {
    if (items === null || starting.current) return;
    if (items.length) {
      had.current = true;
      return;
    }
    if (had.current) return useUi.getState().setTerminalDock(spaceId, false);
    starting.current = true;
    void openSpaceTerminal(spaceId)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        starting.current = false;
      });
  }, [items, spaceId]);

  const list = items ?? [];
  const current = list.find((t) => t.id === tab) ?? list[list.length - 1];
  const select = (id: string) => useUi.getState().setTerminalTab(spaceId, id);
  const hide = () => useUi.getState().setTerminalDock(spaceId, false);

  const close = async (t: TerminalItem, confirmed = false) => {
    setError(null);
    // Ask again: what runs there may have changed since the last look.
    const fresh = await window.strukt
      ?.query<TerminalItem[]>('terminals.list', { spaceId })
      .then((all) => all.find((x) => x.id === t.id))
      .catch(() => t);
    if (!confirmed && fresh?.running) return setAsking(fresh);
    setBusy(true);
    try {
      await closeSpaceTerminal(spaceId, t.id);
      setAsking(null);
      // The last one closed: the dock goes away with it.
      if (list.length <= 1) hide();
      else reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const ids = list.map((t) => t.id);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = ids.indexOf(e.currentTarget.dataset.tab ?? '');
    const next =
      e.key === 'ArrowRight'
        ? ids[(i + 1) % ids.length]
        : e.key === 'ArrowLeft'
          ? ids[(i - 1 + ids.length) % ids.length]
          : undefined;
    if (!next) return;
    e.preventDefault();
    select(next);
  };

  return (
    <section
      className={styles.dock}
      style={{ '--dock-h': `${height}px` } as CSSProperties}
      aria-label="Terminal"
    >
      <Sash size={size} edge="top" label="Resize the terminal" />
      <div className={styles.bar}>
        <div className={ai.atabs} role="tablist" aria-label="Terminals">
          {list.map((t, i) => (
            <Tab
              key={t.id}
              id={t.id}
              label={labelOf(t, i, list)}
              icon={
                t.running ? (
                  <span className={styles.live} role="img" aria-label={`Running ${t.running}`} />
                ) : (
                  <SquareTerminal size={13} aria-hidden />
                )
              }
              selected={current?.id === t.id}
              closeLabel={`Close ${labelOf(t, i, list)}`}
              onSelect={() => select(t.id)}
              onClose={() => void close(t)}
              onKeyDown={onKeyDown}
            />
          ))}
        </div>
        <span className={styles.grow} />
        {error && !asking ? <span className={styles.err}>{error}</span> : null}
        <IconButton
          label="New terminal"
          icon={<Plus size={15} />}
          onClick={() =>
            void openSpaceTerminal(spaceId).catch((e: unknown) =>
              setError(e instanceof Error ? e.message : String(e)),
            )
          }
        />
        <IconButton label="Hide terminal" icon={<ChevronDown size={15} />} onClick={hide} />
      </div>
      <div className={styles.body}>
        {list.map((t) => (
          <TerminalView key={t.id} spaceId={spaceId} id={t.id} active={current?.id === t.id} />
        ))}
      </div>
      <Dialog
        open={asking !== null}
        onOpenChange={(o) => (o ? undefined : setAsking(null))}
        title="Close this terminal?"
        description={
          asking?.running
            ? `${asking.running} is still running in it. Closing the terminal stops it and everything it started.`
            : 'Closing the terminal stops everything running in it.'
        }
        footer={
          <>
            {error ? <span className={styles.err}>{error}</span> : <span style={{ flex: 1 }} />}
            <Button onClick={() => setAsking(null)}>Cancel</Button>
            <Button variant="danger" loading={busy} onClick={() => asking && void close(asking, true)}>
              Close terminal
            </Button>
          </>
        }
      >
        {null}
      </Dialog>
    </section>
  );
}

/** A tab's name: its program, numbered when several share it ("zsh 2"). */
function labelOf(t: TerminalItem, i: number, all: TerminalItem[]): string {
  const same = all.filter((x) => x.title === t.title);
  if (same.length < 2) return t.title;
  return `${t.title} ${all.slice(0, i + 1).filter((x) => x.title === t.title).length}`;
}
