import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CATALOG, entryOf, type CatalogEntry } from './catalog';
import type { Daemon } from './daemon';
import { clip, formatValue } from './format';
import { buildInput, hint, missing, startForm, type Context, type FormState } from './form';
import { GLOBAL_KEYS, resolveKey, VIEWS, viewOf, type ViewDef, type ViewId } from './keymap';
import { LOADERS, type Row, type Tone, type ViewData } from './views';

type Mode =
  | { kind: 'browse' }
  | { kind: 'form'; entry: CatalogEntry; form: FormState; focus: number; error?: string }
  | { kind: 'confirm'; entry: CatalogEntry; form: FormState }
  | { kind: 'palette'; query: string; cursor: number }
  | { kind: 'detail'; title: string; lines: string[]; scroll: number };

export interface AppProps {
  daemon: Daemon;
  /** NO_COLOR: no colors, only bold, dim and the selection marker. */
  noColor?: boolean;
  initialView?: ViewId;
  /** How often to tell the daemon you are here while you press keys (ms). */
  beatEveryMs?: number;
}

const TONES: Record<Tone, string> = { ok: 'green', warn: 'yellow', bad: 'red', dim: 'gray', accent: 'cyan' };

const tierNote = (e: CatalogEntry) =>
  e.kind !== 'mutation' ? '' : e.tier === 'never' ? 'only you' : e.tier === 'confirm' ? 'asks first' : '';

/** An action's result is worth a look when it is more than a yes. */
const worthShowing = (v: unknown) =>
  v !== undefined &&
  v !== null &&
  !(typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length <= 1 && 'ok' in v);

/** Every key of a view, grouped, then the dashboard's own. */
function helpLines(def: ViewDef): string[] {
  const line = (keys: string, e: CatalogEntry) =>
    `${keys.padEnd(4)}${e.title}${tierNote(e) ? `  (${tierNote(e)})` : ''}`;
  const lines = def.bindings.filter((x) => !x.keys.includes(' ')).map((x) => line(x.keys, entryOf(x.path)));
  for (const [g, label] of Object.entries(def.groups ?? {})) {
    lines.push('', `${g}  ${label}`);
    for (const x of def.bindings.filter((x) => x.keys.startsWith(`${g} `)))
      lines.push(`  ${line(x.keys, entryOf(x.path))}`);
  }
  lines.push('', ...Object.entries(GLOBAL_KEYS).map(([k, label]) => `${k.padEnd(8)}${label}`));
  return lines;
}

export function App({ daemon, noColor = false, initialView = 'home', beatEveryMs = 30_000 }: AppProps) {
  const { exit } = useApp();
  const { columns, rows: height } = useWindowSize();
  const width = Math.max(20, columns || 80);
  const [view, setView] = useState<ViewId>(initialView);
  const [loaded, setLoaded] = useState<{ view: ViewId; data: ViewData } | null>(null);
  const [needs, setNeeds] = useState<number | null>(null);
  const [cursor, setCursor] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: 'browse' });
  const [status, setStatus] = useState<{ text: string; tone?: Tone } | null>(null);
  const [busy, setBusy] = useState(false);
  // False while the engine is gone; the daemon reconnects and the view reloads by itself.
  const [connected, setConnected] = useState(true);
  useEffect(() => daemon.onConnection?.(setConnected), [daemon]);
  const lastBeat = useRef(0);
  const lastResult = useRef<{ title: string; value: unknown } | null>(null);

  const color = (tone?: Tone) => (noColor || !tone ? undefined : TONES[tone]);
  const def = viewOf(view);
  const data = loaded?.view === view ? loaded.data : null;
  const rows = useMemo(() => data?.sections.flatMap((s) => s.rows) ?? [], [data]);
  const selected: Row | undefined = rows[Math.min(cursor, rows.length - 1)];

  const reload = useCallback(
    () =>
      Promise.all([
        LOADERS[view](daemon),
        daemon.call('inbox.needsYou').catch(() => null) as Promise<{ cards?: number } | null>,
      ]).then(([next, count]) => {
        setLoaded({ view, data: next });
        setNeeds(count?.cards ?? null);
      }),
    [daemon, view],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    void daemon.call('presence.active').catch(() => {});
  }, [daemon]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = daemon.watch(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void reload(), 250);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [daemon, reload]);

  function switchView(id: ViewId) {
    setView(id);
    setCursor(0);
  }

  const context = (): Context => ({ ...selected?.context });

  async function run(entry: CatalogEntry, form: FormState, confirmed: boolean) {
    let input: unknown;
    try {
      input = buildInput(entry, form, confirmed);
    } catch (error) {
      setMode({ kind: 'form', entry, form, focus: 0, error: (error as Error).message });
      return;
    }
    setMode({ kind: 'browse' });
    setBusy(true);
    setStatus({ text: `${entry.title}…`, tone: 'dim' });
    try {
      const result = await daemon.call(entry.path, input);
      lastResult.current = { title: entry.title, value: result };
      if (entry.kind === 'query') {
        setStatus(null);
        setMode({ kind: 'detail', title: entry.title, lines: formatValue(result), scroll: 0 });
      } else
        setStatus({
          text: `Done: ${entry.title}.${worthShowing(result) ? ' Press . to see what came back.' : ''}`,
          tone: 'ok',
        });
      void reload();
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : String(error), tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }

  /** Reads run now; actions ask first (and `never` ones say they are yours alone). */
  function proceed(entry: CatalogEntry, form: FormState) {
    if (entry.kind === 'mutation' && entry.tier !== 'read') setMode({ kind: 'confirm', entry, form });
    else void run(entry, form, false);
  }

  function begin(entry: CatalogEntry) {
    const form = startForm(entry, context());
    if (missing(form).length)
      setMode({ kind: 'form', entry, form, focus: form.fields.indexOf(missing(form)[0]!) });
    else proceed(entry, form);
  }

  function beat() {
    const now = Date.now();
    if (now - lastBeat.current < beatEveryMs) return;
    lastBeat.current = now;
    void daemon.call('presence.beat', { idleMs: 0, focused: true }).catch(() => {});
  }

  const palette = (query: string) => {
    const q = query.toLowerCase();
    return CATALOG.filter(
      (e) => !q || e.title.toLowerCase().includes(q) || e.cli.includes(q) || e.path.toLowerCase().includes(q),
    );
  };

  useInput((input, key) => {
    beat();
    if (mode.kind === 'form') {
      const field = mode.form.fields[mode.focus];
      if (key.escape) return setMode({ kind: 'browse' });
      if (key.return) return proceed(mode.entry, mode.form);
      if (key.tab || key.downArrow || key.upArrow) {
        const step = key.upArrow || key.shift ? -1 : 1;
        const n = mode.form.fields.length;
        return setMode({ ...mode, focus: (mode.focus + step + n) % n });
      }
      if (!field) return;
      const value = mode.form.values[field.key] ?? '';
      const next =
        key.backspace || key.delete ? value.slice(0, -1) : key.ctrl || key.meta ? value : value + input;
      return setMode({
        ...mode,
        error: undefined,
        form: { ...mode.form, values: { ...mode.form.values, [field.key]: next } },
      });
    }
    if (mode.kind === 'confirm') {
      const { entry, form } = mode;
      if (key.escape || input === 'n') return setMode({ kind: 'browse' });
      if (input === 'e' && form.fields.length) return setMode({ kind: 'form', entry, form, focus: 0 });
      // Yours-only actions take Enter, never a stray "y".
      if (key.return || (entry.tier === 'confirm' && input === 'y')) return void run(entry, form, true);
      return;
    }
    if (mode.kind === 'palette') {
      const matches = palette(mode.query);
      if (key.escape) return setMode({ kind: 'browse' });
      if (key.return) {
        const entry = matches[mode.cursor];
        if (entry) begin(entry);
        else setMode({ kind: 'browse' });
        return;
      }
      if (key.downArrow) return setMode({ ...mode, cursor: Math.min(mode.cursor + 1, matches.length - 1) });
      if (key.upArrow) return setMode({ ...mode, cursor: Math.max(mode.cursor - 1, 0) });
      const query =
        key.backspace || key.delete
          ? mode.query.slice(0, -1)
          : key.ctrl || key.meta
            ? mode.query
            : mode.query + input;
      return setMode({ ...mode, query, cursor: 0 });
    }
    if (mode.kind === 'detail') {
      if (input === 'j' || key.downArrow)
        return setMode({ ...mode, scroll: Math.min(mode.scroll + 1, Math.max(0, mode.lines.length - 1)) });
      if (input === 'k' || key.upArrow) return setMode({ ...mode, scroll: Math.max(0, mode.scroll - 1) });
      if (key.escape || key.return || input === 'q' || input === '?') return setMode({ kind: 'browse' });
      return;
    }

    // Browsing.
    if (pending) {
      const hit = resolveKey(def, pending, input);
      setPending(null);
      if (hit && 'binding' in hit) begin(entryOf(hit.binding.path));
      return;
    }
    if (key.escape) return setStatus(null);
    if (input === 'q') return exit();
    if (input === '?')
      return setMode({ kind: 'detail', title: `${def.title}: keys`, lines: helpLines(def), scroll: 0 });
    if (input === ':') return setMode({ kind: 'palette', query: '', cursor: 0 });
    if (input === 'r') return void reload();
    if (input === '.' && lastResult.current)
      return setMode({
        kind: 'detail',
        title: lastResult.current.title,
        lines: formatValue(lastResult.current.value),
        scroll: 0,
      });
    if (input === 'j' || key.downArrow)
      return setCursor((c) => Math.min(c + 1, Math.max(0, rows.length - 1)));
    if (input === 'k' || key.upArrow) return setCursor((c) => Math.max(c - 1, 0));
    if (key.tab) {
      const i = VIEWS.findIndex((v) => v.id === view);
      return switchView(VIEWS[(i + (key.shift ? -1 : 1) + VIEWS.length) % VIEWS.length]!.id);
    }
    const target = VIEWS.find((v) => v.key === input);
    if (target) return switchView(target.id);
    if (key.return && selected)
      return setMode({
        kind: 'detail',
        title: selected.label,
        lines: formatValue(selected.detail ?? selected.context),
        scroll: 0,
      });
    const hit = resolveKey(def, null, input);
    if (!hit) return;
    if ('group' in hit) return setPending(hit.group);
    begin(entryOf(hit.binding.path));
  });

  // Layout -----------------------------------------------------------------------------------
  const narrow = width < 70;
  const header = (
    <Box>
      <Text bold>Strukt </Text>
      {narrow ? (
        <Text>
          {def.key} {def.title}
          <Text dimColor> 1–9 views</Text>
        </Text>
      ) : (
        VIEWS.map((v) => (
          <Text key={v.id} bold={v.id === view} inverse={v.id === view} dimColor={v.id !== view}>
            {` ${v.key} ${v.title}${v.id === 'inbox' && needs ? ` ${needs}` : ''} `}
          </Text>
        ))
      )}
    </Box>
  );

  let body: ReactNode;
  const bodyHeight = Math.max(3, (height || 24) - 4);
  if (mode.kind === 'form') {
    body = (
      <Box flexDirection="column">
        <Text bold>{mode.entry.title}</Text>
        <Text dimColor>{clip(mode.entry.description, width)}</Text>
        {mode.form.fields.map((f, i) => (
          <Text key={f.key} bold={i === mode.focus}>
            {i === mode.focus ? '› ' : '  '}
            {f.key}
            {f.required ? '' : ' (optional)'}: {mode.form.values[f.key]}
            {i === mode.focus ? '▏' : ''}
            <Text dimColor>{hint(f) ? `  ${hint(f)}` : ''}</Text>
          </Text>
        ))}
        {mode.error ? <Text color={color('bad')}>{mode.error}</Text> : null}
        <Text dimColor>Enter to continue, Tab next field, Esc cancel</Text>
      </Box>
    );
  } else if (mode.kind === 'confirm') {
    const filled = mode.form.fields.filter((f) => mode.form.values[f.key]);
    body = (
      <Box flexDirection="column">
        <Text bold>{mode.entry.title}?</Text>
        <Text>{clip(mode.entry.description, width)}</Text>
        {filled.map((f) => (
          <Text key={f.key} dimColor>
            {clip(`  ${f.key}: ${mode.form.values[f.key]}`, width)}
          </Text>
        ))}
        {mode.entry.tier === 'never' ? (
          <Text color={color('warn')}>Only you can do this. Press Enter to do it, Esc to cancel.</Text>
        ) : (
          <Text color={color('accent')}>
            Press y to do it, n to cancel{mode.form.fields.length ? ', e to edit' : ''}.
          </Text>
        )}
      </Box>
    );
  } else if (mode.kind === 'palette') {
    const matches = palette(mode.query);
    const start = Math.max(0, mode.cursor - (bodyHeight - 3));
    body = (
      <Box flexDirection="column">
        <Text>
          <Text bold>: </Text>
          {mode.query}▏
        </Text>
        {matches.slice(start, start + bodyHeight - 2).map((e, i) => (
          <Text key={e.path} bold={start + i === mode.cursor} wrap="truncate-end">
            {start + i === mode.cursor ? '› ' : '  '}
            {e.title}
            <Text dimColor>
              {'  '}strukt {e.cli}
              {tierNote(e) ? `  (${tierNote(e)})` : ''}
            </Text>
          </Text>
        ))}
        {matches.length ? null : <Text dimColor>No command matches.</Text>}
      </Box>
    );
  } else if (mode.kind === 'detail') {
    body = (
      <Box flexDirection="column">
        <Text bold>{clip(mode.title, width)}</Text>
        {mode.lines.slice(mode.scroll, mode.scroll + bodyHeight - 2).map((line, i) => (
          <Text key={i} wrap="truncate-end">
            {line}
          </Text>
        ))}
        <Text dimColor>j k scroll, Esc back</Text>
      </Box>
    );
  } else if (!data) {
    body = <Text dimColor>Loading {def.title}…</Text>;
  } else {
    const items: ReactNode[] = data.lines.map((l, i) => (
      <Text key={`l${i}`} color={color(l.tone)} dimColor={l.tone === 'dim'} wrap="truncate-end">
        {l.text}
      </Text>
    ));
    let index = 0;
    const rowLines: { node: ReactNode; row: number | null }[] = [];
    for (const section of data.sections) {
      rowLines.push({
        node: (
          <Text key={`s${section.title}`} bold dimColor>
            {section.title.toUpperCase()}
            {section.rows.length ? ` ${section.rows.length}` : ''}
          </Text>
        ),
        row: null,
      });
      if (!section.rows.length && section.empty)
        rowLines.push({
          node: <Text key={`e${section.title}`} dimColor>{`  ${section.empty}`}</Text>,
          row: null,
        });
      for (const r of section.rows) {
        const i = index++;
        const on = i === Math.min(cursor, rows.length - 1);
        rowLines.push({
          row: i,
          node: (
            <Text key={r.id} bold={on} wrap="truncate-end">
              {on ? '› ' : '  '}
              <Text color={color(r.tone)}>{r.label}</Text>
              {r.meta ? <Text dimColor>{`  ${r.meta}`}</Text> : null}
            </Text>
          ),
        });
      }
    }
    // Keep the selected row on screen in a short terminal.
    const room = Math.max(1, bodyHeight - items.length);
    const at = rowLines.findIndex((l) => l.row === Math.min(cursor, rows.length - 1));
    const start = Math.max(0, Math.min(at - Math.floor(room / 2), rowLines.length - room));
    body = (
      <Box flexDirection="column">
        {items}
        {rowLines.slice(start, start + room).map((l) => l.node)}
      </Box>
    );
  }

  const hints =
    mode.kind === 'browse'
      ? pending
        ? def.bindings
            .filter((x) => x.keys.startsWith(`${pending} `))
            .map((x) => `${x.keys.slice(2)} ${entryOf(x.path).title}`)
            .join('  ')
        : [
            ...def.bindings
              .filter((x) => !x.keys.includes(' '))
              .map((x) => `${x.keys} ${entryOf(x.path).title}`),
            ...Object.entries(def.groups ?? {}).map(([k, label]) => `${k} ${label}…`),
          ].join('  ')
      : '';

  return (
    <Box flexDirection="column" width={width}>
      {header}
      <Box flexDirection="column" flexGrow={1} marginTop={1}>
        {body}
      </Box>
      {connected ? null : (
        <Text color={color('bad')} wrap="truncate-end">
          Engine disconnected. Reconnecting…
        </Text>
      )}
      {status ? (
        <Text color={color(status.tone)} dimColor={status.tone === 'dim'} wrap="truncate-end">
          {busy ? '… ' : ''}
          {status.text}
        </Text>
      ) : null}
      {mode.kind === 'browse' ? (
        <Text dimColor wrap="truncate-end">
          {pending ? `${pending} ${def.groups?.[pending] ?? ''}: ` : '? keys  : commands  q quit  '}
          {hints}
        </Text>
      ) : null}
    </Box>
  );
}
