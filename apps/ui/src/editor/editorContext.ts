/**
 * The editor's context for the space's agent (the editor_context tool): open files, the file in
 * front with its selection, and the language servers' problems. The frame posts it, the app
 * checks its shape and passes it to the engine for that space.
 */

export interface EditorContextReport {
  openFiles: string[];
  active: {
    path: string;
    selection: { startLine: number; startColumn: number; endLine: number; endColumn: number };
    selectedText: string;
  } | null;
  problems: {
    path: string;
    line: number;
    column: number;
    severity: 'error' | 'warning' | 'info';
    message: string;
    source?: string;
    code?: string;
  }[];
}

const relPath = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= 1000 &&
  !v.startsWith('/') &&
  !v.split('/').includes('..');
const pos = (v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) < 10_000_000;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);

/** Narrows an untrusted `strukt-editor-context` message. Anything off is dropped, not guessed. */
export function parseEditorContext(data: unknown): EditorContextReport | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const m = data as Record<string, unknown>;
  if (m.type !== 'strukt-editor-context') return undefined;
  const openFiles = Array.isArray(m.openFiles) ? m.openFiles.filter(relPath).slice(0, 40) : [];
  let active: EditorContextReport['active'] = null;
  const a = m.active as Record<string, unknown> | null;
  const s = (a?.selection ?? null) as Record<string, unknown> | null;
  if (
    a &&
    relPath(a.path) &&
    s &&
    pos(s.startLine) &&
    pos(s.startColumn) &&
    pos(s.endLine) &&
    pos(s.endColumn)
  )
    active = {
      path: a.path,
      selection: {
        startLine: s.startLine,
        startColumn: s.startColumn,
        endLine: s.endLine,
        endColumn: s.endColumn,
      },
      selectedText: text(a.selectedText, 4000) ?? '',
    };
  const problems: EditorContextReport['problems'] = [];
  for (const raw of Array.isArray(m.problems) ? m.problems.slice(0, 200) : []) {
    const p = raw as Record<string, unknown>;
    if (!p || !relPath(p.path) || !pos(p.line) || !pos(p.column)) continue;
    if (p.severity !== 'error' && p.severity !== 'warning' && p.severity !== 'info') continue;
    const message = text(p.message, 1000);
    if (!message) continue;
    const source = text(p.source, 100);
    const code = text(p.code, 100);
    problems.push({
      path: p.path,
      line: p.line,
      column: p.column,
      severity: p.severity,
      message,
      ...(source ? { source } : {}),
      ...(code ? { code } : {}),
    });
  }
  return { openFiles, active, problems };
}

/** Passes a frame's context to the engine. Sample data: nothing to pass it to. */
export function reportEditorContext(spaceId: string, report: EditorContextReport): void {
  void window.strukt
    ?.write('editor.reportContext', { spaceId, ...report })
    .catch((error: unknown) => console.warn('[strukt] editor context not passed on:', error));
}
