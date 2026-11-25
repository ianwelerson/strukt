import { getService, ICodeEditorService, ICommandService } from '@codingame/monaco-vscode-api';
import type {
  ICodeEditor,
  IViewZoneChangeAccessor,
} from '@codingame/monaco-vscode-api/vscode/vs/editor/browser/editorBrowser';

/** The code editor widget's zones and overlay widgets; this build's `ICodeEditor` type leaves them out. */
interface OverlayWidget {
  getId(): string;
  getDomNode(): HTMLElement;
  getPosition(): null;
}
type WithZones = {
  changeViewZones(callback: (accessor: IViewZoneChangeAccessor) => void): void;
  addOverlayWidget(widget: OverlayWidget): void;
  removeOverlayWidget(widget: OverlayWidget): void;
  getLayoutInfo(): {
    contentLeft: number;
    contentWidth: number;
    verticalScrollbarWidth: number;
    minimap: { minimapWidth: number };
  };
};
import { EditorOption } from '@codingame/monaco-vscode-api/vscode/vs/editor/common/config/editorOptions';
import { COMMANDS, type AiHunk, type AiHunks } from '@strukt/strukt-vscode';

/**
 * The mock's inline AI bar: a box between the lines, above each AI hunk, saying who changed it
 * and in which turn, with Keep, Revert and Ask why, followed by the lines the AI removed. The
 * VS Code extension API can't put a box between lines, but this frame owns the editors, so it
 * adds editor view zones directly (`changeViewZones`). Data comes from strukt-vscode.
 */

/** What a bar says, as in the mock: "Claude changed this in turn 4". */
export function barText(
  agent: string,
  hunk: Pick<AiHunk, 'turnSeq' | 'state'>,
  summary?: string,
): { who: string; what: string } {
  const why = summary ? `: ${summary.charAt(0).toLowerCase()}${summary.slice(1)}` : '';
  return {
    who: agent,
    what: `changed this in turn ${hunk.turnSeq}${hunk.state === 'edited' ? ', you edited it since' : why}`,
  };
}

/** Builds a bar's DOM. Buttons run the extension's commands by id. */
export function barNode(
  agent: string,
  hunk: AiHunk,
  run: (command: string, id: string) => void,
  lineHeight: number,
  font?: { family: string; size: number },
  summary?: string,
): HTMLElement {
  const zone = document.createElement('div');
  zone.className = 'strukt-agentzone';
  const bar = document.createElement('div');
  bar.className = 'strukt-agentbar';
  const mark = document.createElement('span');
  mark.className = 'strukt-agentbar-mark';
  mark.textContent = '◆';
  const text = document.createElement('span');
  text.className = 'strukt-agentbar-text';
  const { who, what } = barText(agent, hunk, summary);
  text.title = `${who} ${what}`;
  const b = document.createElement('b');
  b.textContent = who;
  text.append(b, ` ${what}`);
  const acts = document.createElement('span');
  acts.className = 'strukt-agentbar-acts';
  const button = (label: string, command: string, primary = false) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = label;
    el.className = primary ? 'strukt-btn' : 'strukt-btn ghost';
    el.addEventListener('mousedown', (e) => e.stopPropagation());
    el.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      run(command, hunk.id);
    });
    return el;
  };
  acts.append(button('Keep', COMMANDS.keepHunk, true));
  if (hunk.state === 'live') acts.append(button('Revert', COMMANDS.revertHunk));
  acts.append(button('Ask why', COMMANDS.askWhy));
  bar.append(mark, text, acts);
  // The box is two lines tall; the removed lines follow it, one editor line each.
  bar.style.height = `${Math.round(lineHeight * 2)}px`;
  zone.append(bar);
  // The lines the AI removed, in red, where they were.
  for (const line of hunk.removed) {
    const row = document.createElement('div');
    row.className = 'strukt-removed';
    row.style.height = `${lineHeight}px`;
    row.style.lineHeight = `${lineHeight}px`;
    if (font) {
      row.style.fontFamily = font.family;
      row.style.fontSize = `${font.size}px`;
    }
    row.textContent = line.replace(/\r?\n$/, '');
    zone.append(row);
  }
  return zone;
}

/** Height of a bar's zone: the box (two lines tall, like the mock's) plus the removed lines. */
export const zoneHeight = (hunk: Pick<AiHunk, 'removed'>, lineHeight: number): number =>
  Math.round(lineHeight * 2) + 8 + hunk.removed.length * lineHeight;

const STYLE = `
.strukt-agentzone { font-family: var(--strukt-ui, -apple-system, system-ui, sans-serif); }
.strukt-agentbar-holder .strukt-agentbar { width: 100%; margin-right: 0; }
.strukt-agentbar {
  display: flex; align-items: center; gap: 10px; box-sizing: border-box;
  margin: 4px 20px 4px 0; padding: 0 10px;
  font-size: 13px; color: var(--vscode-foreground);
  border: 1px solid color-mix(in srgb, var(--vscode-charts-purple, #c678dd) 25%, transparent);
  background: color-mix(in srgb, var(--vscode-charts-purple, #c678dd) 6%, transparent);
  border-radius: 8px; pointer-events: auto;
}
.strukt-agentbar-mark { color: var(--vscode-charts-purple, #c678dd); }
.strukt-agentbar-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.strukt-agentbar b { color: var(--vscode-charts-purple, #c678dd); font-weight: 600; }
.strukt-agentbar-acts { margin-left: auto; display: flex; gap: 4px; flex: none; }
.strukt-btn {
  height: 26px; padding: 0 9px; font: 12.5px inherit; font-family: inherit; border-radius: 7px; cursor: pointer;
  color: var(--vscode-foreground); background: var(--vscode-button-secondaryBackground);
  border: 1px solid var(--vscode-widget-border, transparent);
}
.strukt-btn.ghost { background: transparent; border-color: transparent; }
.strukt-btn:hover { background: var(--vscode-toolbar-hoverBackground); }
.strukt-removed {
  font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
  white-space: pre; padding-left: 4px; color: var(--vscode-foreground);
  background: var(--vscode-diffEditor-removedLineBackground, rgba(224, 108, 117, 0.1));
}
.strukt-removed::before { content: "− "; color: var(--vscode-gitDecoration-deletedResourceForeground, #e06c75); }
`;

/** Keeps a bar above every AI hunk in every open code editor. */
export async function startAgentBars(folder: string): Promise<(model: AiHunks) => void> {
  const editors = await getService(ICodeEditorService);
  const commands = await getService(ICommandService);
  const style = document.createElement('style');
  style.textContent = STYLE;
  document.head.append(style);
  let model: AiHunks = { available: false, turn: null, agent: 'The AI', files: [] };
  // Per editor: the zones that make room between the lines, and the bars drawn over them.
  // A zone sits under the text layer, so its buttons can't be clicked; the bar is an overlay
  // widget kept at the zone's top instead (how VS Code's own inline widgets do it).
  const zones = new Map<ICodeEditor, { ids: string[]; bars: OverlayWidget[] }>();
  let next = 0;
  const prefix = `${folder.replace(/\/$/, '')}/`;
  const run = (command: string, id: string) => void commands.executeCommand(command, id);

  function paint(editor: ICodeEditor) {
    const uri = editor.getModel()?.uri;
    const path = uri && uri.path.startsWith(prefix) ? uri.path.slice(prefix.length) : undefined;
    // A diff editor already shows what changed; the bar is for the file's own editor.
    const inDiff = !!editor.getContainerDomNode().closest('.monaco-diff-editor');
    const hunks: AiHunk[] = (!inDiff && path && model.files.find((f) => f.path === path)?.hunks) || [];
    const lh = editor.getOption(EditorOption.lineHeight) || 20;
    const ed = editor as unknown as WithZones;
    const old = zones.get(editor);
    // Most files have no AI hunks: touching the zones would still schedule an editor render,
    // on every tab switch.
    if (!hunks.length && !old?.ids.length) return;
    for (const bar of old?.bars ?? []) ed.removeOverlayWidget(bar);
    const bars: OverlayWidget[] = [];
    ed.changeViewZones((accessor) => {
      for (const id of old?.ids ?? []) accessor.removeZone(id);
      const ids = hunks.map((h) => {
        const info = editor.getOption(EditorOption.fontInfo);
        const node = barNode(
          model.agent,
          h,
          run,
          lh,
          { family: info.fontFamily, size: info.fontSize },
          model.summaries?.[h.turnId],
        );
        const bar = node.querySelector<HTMLElement>('.strukt-agentbar')!;
        const holder = document.createElement('div');
        holder.className = 'strukt-agentzone strukt-agentbar-holder';
        holder.style.position = 'absolute';
        holder.append(bar);
        // The zone keeps the bar's room, then shows the removed lines.
        const spacer = document.createElement('div');
        spacer.style.height = `${Math.round(lh * 2) + 8}px`;
        node.prepend(spacer);
        const widget: OverlayWidget = {
          getId: () => `strukt.agentbar.${next++}`,
          getDomNode: () => holder,
          getPosition: () => null,
        };
        const id = widget.getId();
        widget.getId = () => id;
        bars.push(widget);
        ed.addOverlayWidget(widget);
        const place = (top: number) => {
          const layout = ed.getLayoutInfo();
          holder.style.top = `${top}px`;
          holder.style.left = `${layout.contentLeft}px`;
          // The text area's whole width (contentWidth already leaves out the minimap and scrollbar).
          holder.style.width = `${Math.max(200, layout.contentWidth - 12)}px`;
        };
        return accessor.addZone({
          afterLineNumber: Math.max(0, h.line - 1),
          heightInPx: zoneHeight(h, lh),
          domNode: node,
          onDomNodeTop: place,
        });
      });
      zones.set(editor, { ids, bars });
    });
  }
  const watch = (editor: ICodeEditor) => {
    editor.onDidChangeModel(() => paint(editor));
    editor.onDidDispose(() => zones.delete(editor));
    paint(editor);
  };
  editors.listCodeEditors().forEach(watch);
  editors.onCodeEditorAdd(watch);
  return (next) => {
    model = next;
    for (const editor of editors.listCodeEditors()) paint(editor);
  };
}
