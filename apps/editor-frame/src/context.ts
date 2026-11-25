/** Starts the editor_context reports: see `contextReport.ts` for what goes in one. */
import { getService, ICodeEditorService, IEditorService, IMarkerService } from '@codingame/monaco-vscode-api';
import { buildContext, CONTEXT_QUIET_MS, type EditorContextMessage, type RawMarker } from './contextReport';

/** Starts reporting the editor's context to the app. */
export async function reportEditorContext(folder: string): Promise<void> {
  if (window.parent === window) return;
  const editors = await getService(IEditorService);
  const code = await getService(ICodeEditorService);
  const markers = await getService(IMarkerService);
  const read = (): EditorContextMessage => {
    const editor = code.getActiveCodeEditor();
    const model = editor?.getModel();
    const sel = editor?.getSelection();
    return buildContext(folder, {
      openFiles: editors.editors.map((e) => e.resource?.path),
      active:
        model && sel
          ? {
              path: model.uri.path,
              selection: {
                startLine: sel.startLineNumber,
                startColumn: sel.startColumn,
                endLine: sel.endLineNumber,
                endColumn: sel.endColumn,
              },
              text: sel.isEmpty() ? '' : model.getValueInRange(sel),
            }
          : null,
      markers: markers.read({ take: 2000 }) as unknown as RawMarker[],
    });
  };
  let last = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      const message = read();
      const key = JSON.stringify(message);
      if (key === last) return;
      last = key;
      window.parent.postMessage(message, '*');
    }, CONTEXT_QUIET_MS);
  };
  markers.onMarkerChanged(send);
  editors.onDidVisibleEditorsChange(send);
  editors.onDidEditorsChange(send);
  const watch = (e: {
    onDidChangeCursorSelection(f: () => void): unknown;
    onDidChangeModel(f: () => void): unknown;
  }) => {
    e.onDidChangeCursorSelection(send);
    e.onDidChangeModel(send);
  };
  code.listCodeEditors().forEach(watch);
  code.onCodeEditorAdd((e) => {
    watch(e);
    send();
  });
  send();
}
