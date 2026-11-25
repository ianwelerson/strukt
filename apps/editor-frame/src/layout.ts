import {
  getService,
  ICodeEditorService,
  IMarkerService,
  IPaneCompositePartService,
  IWorkbenchLayoutService,
} from '@codingame/monaco-vscode-api';
import { Parts } from '@codingame/monaco-vscode-api/vscode/vs/workbench/services/layout/browser/layoutService';
import { ViewContainerLocation } from '@codingame/monaco-vscode-api/vscode/vs/workbench/common/views';
import { stateReporter } from './stateReporter';

/**
 * Strukt's layout around the workbench (D4.6): VS Code's own activity bar, status bar, title
 * bar and accounts are off; Strukt draws its own. The list lives in `@strukt/editor/workbench`
 * so the daemon can keep these settings out of your imported ones.
 */
export { LAYOUT_DEFAULTS } from '@strukt/editor/workbench';

/** What the frame tells the app about its editor, for Strukt's activity and status bars. */
export interface EditorStateMessage {
  type: 'strukt-editor-state';
  /** The side view on screen (`workbench.view.explorer`, …), or null when the side bar is hidden. */
  view: string | null;
  cursor: { line: number; column: number } | null;
  language: string | null;
  problems: { errors: number; warnings: number };
}

/** View container ids → the command that shows them (what Strukt's activity bar sends back). */
const VIEW_COMMANDS: Record<string, string> = {
  'workbench.view.explorer': 'workbench.view.explorer',
  'workbench.view.search': 'workbench.view.search',
  'workbench.view.scm': 'workbench.view.scm',
  'workbench.view.extensions': 'workbench.view.extensions',
  'workbench.view.debug': 'workbench.view.debug',
};

/** Reports the editor state to the parent when it changes (see `stateReporter`). */
export async function reportEditorState(): Promise<void> {
  if (window.parent === window) return;
  const panes = await getService(IPaneCompositePartService);
  const layout = await getService(IWorkbenchLayoutService);
  const editors = await getService(ICodeEditorService);
  const markers = await getService(IMarkerService);
  const read = (): EditorStateMessage => {
    const active = panes.getActivePaneComposite(ViewContainerLocation.Sidebar)?.getId() ?? null;
    const visible = layout.isVisible(Parts.SIDEBAR_PART);
    const editor = editors.getFocusedCodeEditor() ?? editors.getActiveCodeEditor();
    const position = editor?.getPosition();
    const stats = markers.getStatistics();
    return {
      type: 'strukt-editor-state',
      view: visible && active ? (VIEW_COMMANDS[active] ?? active) : null,
      cursor: position ? { line: position.lineNumber, column: position.column } : null,
      language: editor?.getModel()?.getLanguageId() ?? null,
      problems: { errors: stats.errors, warnings: stats.warnings },
    };
  };
  const send = stateReporter(read, (message) => window.parent.postMessage(message, '*'), {
    frame: (f) => requestAnimationFrame(f),
    later: (f, ms) => setTimeout(f, ms),
    cancel: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  });
  panes.onDidPaneCompositeOpen(send);
  panes.onDidPaneCompositeClose(send);
  layout.onDidChangePartVisibility(send);
  markers.onMarkerChanged(send);
  const watch = (editor: {
    onDidChangeCursorPosition(f: () => void): unknown;
    onDidChangeModel(f: () => void): unknown;
    onDidFocusEditorText(f: () => void): unknown;
  }) => {
    editor.onDidChangeCursorPosition(send);
    editor.onDidChangeModel(send);
    editor.onDidFocusEditorText(send);
  };
  editors.listCodeEditors().forEach(watch);
  editors.onCodeEditorAdd((e) => {
    watch(e);
    send();
  });
  send();
}
