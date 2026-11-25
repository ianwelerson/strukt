/**
 * The editor_context tool: what you have open in a space's editor, for its agent. The frame
 * reports open files, the file in front with its selection and the problems the language servers
 * found (TypeScript, ESLint and the rest). The daemon keeps the last report per space in memory
 * only and the agent reads it, so "fix this", "what I selected" and "the errors I see" mean the
 * same to it as to you. Paths are the space's own: nothing outside its folder is reported.
 */
import type { EditorContextControl, EditorContextReport } from '@strukt/api';
import type { HostTool, HostToolResult } from '@strukt/providers';
import { z } from 'zod';

export const EDITOR_CONTEXT_TOOL = 'editor_context';

/** A report older than this says the editor may have changed since. */
export const EDITOR_CONTEXT_STALE_MS = 10 * 60_000;

export interface EditorContexts extends EditorContextControl {
  get(spaceId: string): { report: EditorContextReport; at: number } | undefined;
  forget(spaceId: string): void;
}

export function createEditorContexts(now: () => number = Date.now): EditorContexts {
  const last = new Map<string, { report: EditorContextReport; at: number }>();
  return {
    report: (spaceId, report) => void last.set(spaceId, { report, at: now() }),
    get: (spaceId) => last.get(spaceId),
    forget: (spaceId) => void last.delete(spaceId),
  };
}

export const EditorContextArgs = z
  .object({
    /** Only problems of this severity or worse. */
    severity: z.enum(['error', 'warning', 'info']).default('warning'),
    /** Only problems in this file (a path in the space). */
    path: z.string().max(1000).optional(),
  })
  .strict();

const RANK = { error: 0, warning: 1, info: 2 } as const;

const ago = (ms: number) =>
  ms < 60_000
    ? `${Math.max(1, Math.round(ms / 1000))} seconds ago`
    : `${Math.round(ms / 60_000)} minutes ago`;

/** The tool for one space. */
export function editorContextTool(
  contexts: Pick<EditorContexts, 'get'>,
  spaceId: string,
  now: () => number = Date.now,
): HostTool {
  return {
    name: EDITOR_CONTEXT_TOOL,
    description:
      "What the user has open in this space's editor: open files, the file in front with the cursor or selection (and the selected text), " +
      "and the problems the editor's language servers show (TypeScript, ESLint and others), errors first. Use it when the user says this, here, " +
      'the selection or the errors I see. Problems cover the files the language servers checked, usually the open ones: for the whole project run the type checker or linter. ' +
      'severity: error, warning (default) or info. path: only one file.',
    input: EditorContextArgs,
    readOnly: true,
    run: async (raw): Promise<HostToolResult> => {
      const parsed = EditorContextArgs.safeParse(raw ?? {});
      if (!parsed.success)
        return {
          text: 'Give severity as error, warning or info, and path as a file in the space.',
          isError: true,
        };
      const seen = contexts.get(spaceId);
      if (!seen)
        return {
          text: "The editor isn't open for this space, so there is nothing to read. Ask the user, or run the type checker or linter for problems.",
        };
      const { report, at } = seen;
      const age = now() - at;
      const lines: string[] = [
        `As of ${ago(age)}${age > EDITOR_CONTEXT_STALE_MS ? ' (the editor may have changed since)' : ''}.`,
      ];
      lines.push(report.openFiles.length ? `Open files: ${report.openFiles.join(', ')}` : 'No files open.');
      if (report.active) {
        const s = report.active.selection;
        const where =
          s.startLine === s.endLine && s.startColumn === s.endColumn
            ? `cursor at line ${s.startLine}, column ${s.startColumn}`
            : `selection from line ${s.startLine}:${s.startColumn} to ${s.endLine}:${s.endColumn}`;
        lines.push(`In front: ${report.active.path}, ${where}.`);
        if (report.active.selectedText) lines.push(`Selected text:\n${report.active.selectedText}`);
      }
      const { severity, path } = parsed.data;
      const problems = report.problems.filter(
        (p) => RANK[p.severity] <= RANK[severity] && (!path || p.path === path.replace(/^\.\//, '')),
      );
      if (!problems.length)
        lines.push(`No ${severity === 'error' ? 'errors' : 'problems'} shown${path ? ` in ${path}` : ''}.`);
      else {
        lines.push(`Problems (${problems.length}):`);
        for (const p of problems)
          lines.push(
            `${p.path}:${p.line}:${p.column} ${p.severity} ${p.message}${p.source ? ` [${p.source}${p.code ? ` ${p.code}` : ''}]` : ''}`,
          );
      }
      return { text: lines.join('\n') };
    },
  };
}
