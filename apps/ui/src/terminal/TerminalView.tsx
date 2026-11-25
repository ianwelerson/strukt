import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { clsx } from 'clsx';
import { useEffect, useRef, useState } from 'react';
import { savedEditorTheme } from '../editorTheme';
import styles from './Terminal.module.css';

/** Fonts a shell prompt's symbols often need, used when the app's mono font lacks a glyph. */
const PROMPT_SYMBOL_FONTS = [
  '"Symbols Nerd Font Mono"',
  '"MesloLGS NF"',
  '"MesloLGS Nerd Font"',
  '"JetBrainsMono Nerd Font"',
  '"Hack Nerd Font"',
  '"FiraCode Nerd Font"',
  'monospace',
];

/** The ANSI colors a VS Code theme names, as xterm's theme takes them. */
const ANSI: [keyof ITheme, string][] = [
  ['black', 'ansiBlack'],
  ['red', 'ansiRed'],
  ['green', 'ansiGreen'],
  ['yellow', 'ansiYellow'],
  ['blue', 'ansiBlue'],
  ['magenta', 'ansiMagenta'],
  ['cyan', 'ansiCyan'],
  ['white', 'ansiWhite'],
  ['brightBlack', 'ansiBrightBlack'],
  ['brightRed', 'ansiBrightRed'],
  ['brightGreen', 'ansiBrightGreen'],
  ['brightYellow', 'ansiBrightYellow'],
  ['brightBlue', 'ansiBrightBlue'],
  ['brightMagenta', 'ansiBrightMagenta'],
  ['brightCyan', 'ansiBrightCyan'],
  ['brightWhite', 'ansiBrightWhite'],
];

/**
 * The terminal's colors, from the active theme: the app's tokens for its surface and text, and
 * the theme's own terminal colors when an editor shared them. Nothing is hard-coded.
 */
export function terminalTheme(el: HTMLElement = document.documentElement): ITheme {
  const css = getComputedStyle(el);
  const token = (name: string) => css.getPropertyValue(name).trim() || undefined;
  const colors = savedEditorTheme()?.colors ?? {};
  const theme: ITheme = {};
  const put = (key: keyof ITheme, value: string | undefined) => {
    if (value) (theme as Record<string, string>)[key] = value;
  };
  put('background', colors['terminal.background'] ?? token('--bg'));
  put('foreground', colors['terminal.foreground'] ?? token('--fg'));
  put('cursor', colors['terminalCursor.foreground'] ?? token('--accent'));
  put('selectionBackground', colors['terminal.selectionBackground'] ?? token('--sel'));
  for (const [key, name] of ANSI) put(key, colors[`terminal.${name}`]);
  if (!colors['terminal.ansiRed']) {
    put('red', token('--red'));
    put('green', token('--green'));
    put('yellow', token('--yellow'));
    put('blue', token('--blue'));
    put('magenta', token('--purple'));
    put('cyan', token('--cyan'));
  }
  return theme;
}

/**
 * One terminal, drawn with xterm: it replays what the terminal printed while no window watched,
 * then follows it; what you type goes to the engine, and a new size goes there too.
 */
export function TerminalView({ spaceId, id, active }: { spaceId: string; id: string; active: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<{ term: Terminal; fit: FitAddon } | null>(null);
  const [ended, setEnded] = useState<string | null>(null);

  useEffect(() => {
    const el = host.current;
    const bridge = window.strukt;
    if (!el || !bridge?.attachTerminal) return;
    const css = getComputedStyle(document.documentElement);
    const term = new Terminal({
      // The app's mono font, then fonts that carry prompt symbols (powerline, file icons).
      fontFamily: [css.getPropertyValue('--font-mono').trim() || 'monospace', ...PROMPT_SYMBOL_FONTS].join(
        ', ',
      ),
      fontSize: 12.5,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 5000,
      macOptionIsMeta: true,
      allowProposedApi: false,
      theme: terminalTheme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, '_blank', 'noopener')));
    try {
      term.open(el);
    } catch {
      // A window that can't draw it (no canvas): say so instead of failing the space.
      term.dispose();
      queueMicrotask(() => setEnded("This terminal can't be shown here."));
      return;
    }
    view.current = { term, fit };

    // What you type goes out in one write per tick, so a paste is one call.
    let typed = '';
    const flush = () => {
      const data = typed;
      typed = '';
      if (data) void bridge.write('terminals.write', { spaceId, id, data }).catch(() => {});
    };
    const input = term.onData((data) => {
      if (!typed) queueMicrotask(flush);
      typed += data;
    });

    let size = { cols: 0, rows: 0 };
    const resize = () => {
      if (!el.offsetParent && el.clientWidth === 0) return;
      try {
        fit.fit();
      } catch {
        return;
      }
      if (term.cols === size.cols && term.rows === size.rows) return;
      size = { cols: term.cols, rows: term.rows };
      void bridge
        .write('terminals.resize', { spaceId, id, cols: term.cols, rows: term.rows })
        .catch(() => {});
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : null;
    observer?.observe(el);
    resize();

    // Everything it printed, then what it prints next; chunks it already showed are skipped.
    let shown = 0;
    const detach = bridge.attachTerminal(spaceId, id, 0, (chunk) => {
      if ('data' in chunk) {
        const end = chunk.offset + chunk.data.length;
        if (end <= shown) return;
        term.write(chunk.data.slice(Math.max(0, shown - chunk.offset)));
        shown = end;
      } else if ('exit' in chunk) {
        setEnded('This terminal ended.');
      } else {
        setEnded(chunk.error);
      }
    });

    // A new theme: the terminal follows it.
    const themed = new MutationObserver(() => {
      term.options.theme = terminalTheme();
    });
    themed.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'data-theme', 'class'],
    });

    return () => {
      detach();
      input.dispose();
      observer?.disconnect();
      themed.disconnect();
      flush();
      view.current = null;
      term.dispose();
    };
  }, [spaceId, id]);

  // Shown again: fit it to the dock and give it the keys.
  useEffect(() => {
    const v = view.current;
    if (!active || !v) return;
    const frame = requestAnimationFrame(() => {
      try {
        v.fit.fit();
      } catch {
        // Not laid out yet.
      }
      v.term.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);

  return (
    <div className={clsx(styles.view, !active && styles.hidden)} role="tabpanel" aria-label="Terminal output">
      <div ref={host} className={styles.xterm} />
      {ended ? <p className={styles.ended}>{ended}</p> : null}
    </div>
  );
}
