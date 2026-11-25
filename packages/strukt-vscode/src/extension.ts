import type * as vscode from 'vscode';
import type { StruktChannel } from './channel';
import { activateChanges, REFRESH_MS } from './changes';
import { agentLog, linkedPackages, runView } from './views';
import { COMMANDS } from './manifest';
import type { AiHunks } from './protocol';

export type VsCode = typeof vscode;

export interface ActivateOptions {
  /** The space's folder, as an absolute path on the editor server. */
  folder: string;
  /** Who makes the AI changes, for labels: "Claude". Strukt says it with the changes. */
  agent?: string;
  /** How often the AI changes are reloaded (ms). */
  refreshMs?: number;
  /**
   * The host draws the inline AI bar itself (the editor frame's view zones) and gets the
   * changes here; the CodeLens bar is then left out.
   */
  onChanges?: (changes: AiHunks) => void;
}

/** `src/a.ts` for a file inside the space's folder, or undefined. */
export function relativePath(folder: string, uri: { path: string }): string | undefined {
  const root = folder.endsWith('/') ? folder.slice(0, -1) : folder;
  if (!uri.path.startsWith(`${root}/`)) return undefined;
  return uri.path.slice(root.length + 1);
}

const fence = (text: string) => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(longest + 1);
};

/** The draft "Send selection to AI" puts in the composer. */
export function selectionDraft(
  path: string,
  from: number,
  to: number,
  language: string,
  text: string,
): string {
  const where = from === to ? `line ${from}` : `lines ${from}–${to}`;
  const f = fence(text);
  return `In \`${path}\`, ${where}:\n\n${f}${language}\n${text.replace(/\n$/, '')}\n${f}\n\n`;
}

export const fileDraft = (path: string): string => `About \`${path}\`: `;

/**
 * What Create ticket starts with from the editor: the selected code with where it is, or the
 * file. The title is the selection's first line when it is short text, else empty.
 */
export function ticketDraft(
  editor: Pick<vscode.TextEditor, 'selection' | 'document'>,
  path: string,
): { title: string; description: string } {
  const { selection, document } = editor;
  if (selection.isEmpty) return { title: '', description: `In \`${path}\`.\n` };
  const { start, end } = selection;
  const text = document.getText(selection);
  const to = end.character === 0 && end.line > start.line ? end.line : end.line + 1;
  const first = text.trim().split('\n')[0]!.trim();
  // A comment or a sentence makes a title; code doesn't.
  const prose = /^(\/\/|#|\*|--)\s*\S/.test(first) || /^[A-Za-z][\w ,.'-]{6,}$/.test(first);
  const title = prose
    ? first
        .replace(/^(\/\/|#|\*|--)\s*/, '')
        .replace(/^(TODO|FIXME)[:\s]+/i, '')
        .slice(0, 120)
    : '';
  return { title, description: selectionDraft(path, start.line + 1, to, document.languageId, text) };
}

/**
 * Starts the extension inside an editor frame. Everything it asks of Strukt goes through
 * `channel`; it holds no token and talks to no server itself.
 */
export function activate(api: VsCode, channel: StruktChannel, options: ActivateOptions): vscode.Disposable {
  const subscriptions: vscode.Disposable[] = [];
  // Whether this space's editor is on screen. Hidden ones (warm, behind another space) stop
  // polling Strukt, so they take no time from the editor you're in.
  let visible = true;
  const shown = () => visible;
  subscriptions.push(
    channel.onEvent((event) => {
      if (event.event === 'visibility') visible = event.visible;
    }),
  );
  const draft = async (text: string) => {
    try {
      await channel.request('ai.draft', { text });
    } catch (error) {
      void api.window.showErrorMessage(`The message couldn't go to the AI box: ${String(error)}`);
    }
  };

  subscriptions.push(
    api.commands.registerCommand(COMMANDS.sendSelection, async () => {
      const editor = api.window.activeTextEditor;
      const path = editor && relativePath(options.folder, editor.document.uri);
      if (!editor || !path || editor.selection.isEmpty) return;
      const { start, end } = editor.selection;
      await draft(
        selectionDraft(
          path,
          start.line + 1,
          end.character === 0 && end.line > start.line ? end.line : end.line + 1,
          editor.document.languageId,
          editor.document.getText(editor.selection),
        ),
      );
    }),
    api.commands.registerCommand(COMMANDS.askAboutFile, async (uri?: vscode.Uri) => {
      const target = uri ?? api.window.activeTextEditor?.document.uri;
      const path = target && relativePath(options.folder, target);
      if (path) await draft(fileDraft(path));
    }),
    // Create ticket: the app's dialog, prefilled with the selection (or the file) you're on.
    api.commands.registerCommand(COMMANDS.createTicket, async () => {
      const editor = api.window.activeTextEditor;
      const path = editor && relativePath(options.folder, editor.document.uri);
      const params = path ? ticketDraft(editor, path) : { title: '', description: '' };
      try {
        await channel.request('ticket.draft', params);
      } catch (error) {
        void api.window.showErrorMessage(`Create ticket didn't open: ${String(error)}`);
      }
    }),
  );

  // Take over (D5.7): the app asks for the AI session in a terminal, in the space's folder.
  subscriptions.push(
    channel.onEvent((event) => {
      if (event.event !== 'terminal') return;
      const [program, ...args] = event.command;
      const terminal = api.window.createTerminal({
        name: event.name,
        shellPath: program!,
        shellArgs: args,
        cwd: options.folder,
      });
      terminal.show();
    }),
  );

  subscriptions.push(
    activateChanges(api, channel, { ...options, shown }),
    linkedPackages(api, options.folder),
    agentLog(api, channel, options.refreshMs ?? REFRESH_MS, shown),
    runView(api, channel, { running: 1_000, idle: options.refreshMs ?? REFRESH_MS }, shown),
  );
  return api.Disposable.from(...subscriptions);
}
