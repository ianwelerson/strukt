import { setGlobalPaneHeaderSize } from '@codingame/monaco-vscode-api/vscode/vs/base/browser/ui/splitview/paneview';
import { Part } from '@codingame/monaco-vscode-api/vscode/vs/workbench/browser/part';
import { EditorTabsControl } from '@codingame/monaco-vscode-api/vscode/vs/workbench/browser/parts/editor/editorTabsControl';
import { ModernUIContribution } from '@codingame/monaco-vscode-view-common-service-override/vscode/vs/workbench/contrib/modernUI/browser/modernUI.contribution';

/**
 * Strukt's row heights (DESIGN.md: panel and tabs 40), so the workbench's editor tabs line up
 * with the AI panel's tabs and Strukt's side panel titles beside the frame.
 */
export const TAB_HEIGHT = 40;
/** The side bar's and the panel's title rows (VS Code draws 35): Strukt's panel titles. */
export const PART_TITLE_HEIGHT = 40;
/** A view's section header in the side bar (VS Code draws 22): the Space panel's sections. */
export const PANE_HEADER_HEIGHT = 30;

/** The workbench's layout constants for a part's title, header and footer rows. */
interface PartLayoutStatics {
  TITLE_HEIGHT?: number;
  HEADER_HEIGHT?: number;
  FOOTER_HEIGHT?: number;
}

let partsPatched = false;

/**
 * Sets the workbench's row heights to Strukt's. The workbench lays its parts out from these
 * numbers (not from CSS), so they are set before it starts; style.css draws the rows at the
 * same heights. Compact tabs keep VS Code's height.
 *
 * The part title height lives on a class the workbench doesn't export; every part holds an
 * instance of it, so the first part created sets it, before anything is laid out.
 */
export function applyChromeSizes(): void {
  const heights = (EditorTabsControl as unknown as { EDITOR_TAB_HEIGHT?: { normal: number } })
    .EDITOR_TAB_HEIGHT;
  if (heights && typeof heights.normal === 'number') heights.normal = TAB_HEIGHT;
  setGlobalPaneHeaderSize(PANE_HEADER_HEIGHT);
  if (partsPatched) return;
  partsPatched = true;
  // The workbench's opt-in modern look sets the header size when it starts and whenever it's
  // turned on or off; off, it puts back VS Code's 22 px. Strukt's height stands in for that.
  const modern = ModernUIContribution.prototype as unknown as {
    applyPaneHeaderSize: (enabled: boolean) => void;
  };
  const applyPaneHeaderSize = modern.applyPaneHeaderSize;
  modern.applyPaneHeaderSize = function (this: unknown, enabled: boolean) {
    if (enabled) applyPaneHeaderSize.call(this, enabled);
    else setGlobalPaneHeaderSize(PANE_HEADER_HEIGHT);
  };
  const proto = Part.prototype as unknown as { create: (...args: unknown[]) => void };
  const create = proto.create;
  proto.create = function (this: { partLayout?: { constructor: PartLayoutStatics } }, ...args) {
    create.apply(this, args);
    const layout = this.partLayout?.constructor;
    if (layout && typeof layout.TITLE_HEIGHT === 'number') {
      layout.TITLE_HEIGHT = PART_TITLE_HEIGHT;
      layout.HEADER_HEIGHT = PART_TITLE_HEIGHT;
      layout.FOOTER_HEIGHT = PART_TITLE_HEIGHT;
    }
  };
}
