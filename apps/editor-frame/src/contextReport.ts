/**
 * What the space's agent may know about your editor (the editor_context tool): the files you
 * have open, the one in front with its selection, and the problems the language servers found.
 * Only files in the space's folder are named, by their path in it. The frame posts it to the app
 * once things have been quiet for a second, and only when it changed; the app passes it to the
 * engine, which keeps the last one in memory.
 */

/** The most problems, open files and selected characters one report carries. */
export const CONTEXT_LIMITS = { problems: 200, files: 40, selection: 4000 } as const;
/** How long the frame waits for things to be quiet before it reports. */
export const CONTEXT_QUIET_MS = 1000;

export interface EditorProblem {
  path: string;
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
  source?: string;
  code?: string;
}

export interface EditorSelection {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface EditorContextMessage {
  type: 'strukt-editor-context';
  /** Open files, in tab order, as paths in the space's folder. */
  openFiles: string[];
  /** The file in front, where the cursor is and what is selected (empty when nothing is). */
  active: {
    path: string;
    selection: EditorSelection;
    selectedText: string;
  } | null;
  problems: EditorProblem[];
}

/** A file's path in the space's folder, or null when it is somewhere else. */
export function inFolder(folder: string, filePath: string | undefined): string | null {
  if (!filePath) return null;
  const root = folder.replace(/\/+$/, '');
  if (!filePath.startsWith(`${root}/`)) return null;
  const rel = filePath.slice(root.length + 1);
  return rel.split('/').includes('..') ? null : rel;
}

/** Marker severities as the workbench numbers them. */
const SEVERITY: Record<number, EditorProblem['severity'] | undefined> = {
  8: 'error',
  4: 'warning',
  2: 'info',
};

export interface RawMarker {
  resource: { path: string };
  severity: number;
  message: string;
  source?: string;
  code?: string | { value: string };
  startLineNumber: number;
  startColumn: number;
}

/** The report, from what the workbench says. Errors first, then warnings, then the rest. */
export function buildContext(
  folder: string,
  read: {
    openFiles: readonly (string | undefined)[];
    active: { path: string | undefined; selection: EditorSelection; text: string } | null;
    markers: readonly RawMarker[];
  },
): EditorContextMessage {
  const openFiles = [
    ...new Set(read.openFiles.map((p) => inFolder(folder, p)).filter((p): p is string => !!p)),
  ].slice(0, CONTEXT_LIMITS.files);
  const activePath = read.active ? inFolder(folder, read.active.path) : null;
  const rank = { error: 0, warning: 1, info: 2 } as const;
  const problems = read.markers
    .map((m): EditorProblem | null => {
      const path = inFolder(folder, m.resource.path);
      const severity = SEVERITY[m.severity];
      if (!path || !severity) return null;
      const code = typeof m.code === 'string' ? m.code : m.code?.value;
      return {
        path,
        line: m.startLineNumber,
        column: m.startColumn,
        severity,
        message: m.message.slice(0, 1000),
        ...(m.source ? { source: m.source } : {}),
        ...(code ? { code: String(code) } : {}),
      };
    })
    .filter((p): p is EditorProblem => !!p)
    .sort((a, b) => rank[a.severity] - rank[b.severity] || a.path.localeCompare(b.path) || a.line - b.line)
    .slice(0, CONTEXT_LIMITS.problems);
  return {
    type: 'strukt-editor-context',
    openFiles,
    active:
      read.active && activePath
        ? {
            path: activePath,
            selection: read.active.selection,
            selectedText: read.active.text.slice(0, CONTEXT_LIMITS.selection),
          }
        : null,
    problems,
  };
}
