import { statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

/** Tools that change files. Their calls feed the Changes list. */
export const FILE_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const clip = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The file a tool call reads or writes, relative to the space's folder when inside it. */
export function toolFile(input: unknown, cwd?: string): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const o = input as Record<string, unknown>;
  const file = str(o.file_path) ?? str(o.notebook_path) ?? str(o.path);
  if (!file) return undefined;
  if (cwd && isAbsolute(file)) {
    const rel = relative(cwd, file);
    if (!rel.startsWith('..') && !isAbsolute(rel)) return rel;
  }
  return file;
}

/**
 * The space's file a tool's result names, when the whole result is one path (an MCP tool that
 * writes a report, say): relative to the space's folder, and only for a file that is there.
 */
export function resultFile(output: string, cwd: string): string | undefined {
  const line = output.trim();
  if (!line || line.length > 500 || /[\n\r]/.test(line)) return undefined;
  const full = resolve(cwd, line.replace(/^file:\/\//, ''));
  const rel = relative(cwd, full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return undefined;
  try {
    return statSync(full).isFile() ? rel : undefined;
  } catch {
    return undefined;
  }
}

/** A short line for the working row and the work fold: "Read src/price.ts", "Run pnpm test". */
export function summarizeTool(name: string, input: unknown, cwd?: string): string {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const file = toolFile(input, cwd);
  switch (name) {
    case 'Read':
      return `Read ${file ?? 'a file'}`;
    case 'Write':
      return `Write ${file ?? 'a file'}`;
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return `Edit ${file ?? 'a file'}`;
    case 'Bash':
      return `Run ${clip(str(o.command) ?? 'a command')}`;
    case 'Grep':
      return `Search for ${clip(str(o.pattern) ?? 'text', 60)}`;
    case 'Glob':
      return `Find ${clip(str(o.pattern) ?? 'files', 60)}`;
    case 'WebFetch':
      return `Open ${clip(str(o.url) ?? 'a page', 60)}`;
    case 'WebSearch':
      return `Search the web for ${clip(str(o.query) ?? 'something', 60)}`;
    case 'Task':
    case 'Agent':
      return `Hand off: ${clip(str(o.description) ?? 'a subtask', 60)}`;
    default:
      return file ? `${name} ${file}` : name;
  }
}
