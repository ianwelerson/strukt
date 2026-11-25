import { clsx } from 'clsx';
import { Blocks, Files, GitBranch, Search } from 'lucide-react';
import type { ReactNode } from 'react';
import styles from '../shell/Shell.module.css';
import { sendHostCommand } from './EditorFrames';
import { useEditorPool } from './pool';

interface Item {
  id: string;
  label: string;
  icon: ReactNode;
  /** A workbench view container, shown by running this command in the frame. */
  view: string;
}

/** The activity bar: the workbench's views. The space's own details live in its Overview. */
export const ITEMS: Item[] = [
  { id: 'explorer', label: 'Explorer', icon: <Files />, view: 'workbench.view.explorer' },
  { id: 'search', label: 'Search', icon: <Search />, view: 'workbench.view.search' },
  { id: 'scm', label: 'Source control', icon: <GitBranch />, view: 'workbench.view.scm' },
  { id: 'ext', label: 'Extensions', icon: <Blocks />, view: 'workbench.view.extensions' },
];

/**
 * The space's activity bar (D4.6). It drives the workbench's side views in the frame, whose
 * own activity bar is hidden. It holds views only, like VS Code's: clicking the open view hides
 * the side bar (so does ⌘B in the editor). The space's details, checks and PR are in its
 * Overview, beside Editor and AI. The app's one sidebar toggle is in the title bar and Settings
 * sits at the sidebar's bottom, so no control repeats beside another; the editor's own settings
 * are in the space's More menu.
 */
export function ActivityBar({ spaceId }: { spaceId: string }) {
  const view = useEditorPool((s) => s.editorState[spaceId]?.view ?? null);
  const active = view ? (ITEMS.find((i) => i.view === view)?.id ?? null) : null;
  const choose = (item: Item) => {
    // A second click on the open view hides the side bar, as in VS Code.
    if (view === item.view) sendHostCommand(spaceId, 'workbench.action.closeSidebar');
    else sendHostCommand(spaceId, item.view);
  };
  return (
    <nav className={styles.actbar} aria-label="Space views">
      {ITEMS.map((item) => (
        <button
          key={item.id}
          type="button"
          className={clsx(styles.ab, active === item.id && styles.abOn)}
          aria-label={item.label}
          aria-pressed={active === item.id}
          title={active === item.id ? `Hide ${item.label}` : item.label}
          onClick={() => choose(item)}
        >
          {item.icon}
        </button>
      ))}
    </nav>
  );
}
