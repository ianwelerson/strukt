import { SETTINGS_CATALOG } from '@strukt/shared/browser';
import { CatalogRows, useExplained } from '../settings/CatalogForm';
import { EditorLayerRows } from '../settings/EditorLayers';
import styles from '../shell/Shell.module.css';

/** Settings rows a space can have its own value for, as the mock marks them. */
const SPACE_KEYS = ['prs.openDraft', 'prs.oneCommit', 'prs.evidence'];

/**
 * Settings for this space (ADR 0012): the editor settings you changed in its editor and the PR
 * rows that can differ per space, each with where it comes from and Make it the project's or
 * the app's.
 */
export function SpaceSettings({ spaceId }: { spaceId: string }) {
  const level = { scope: 'space' as const, id: spaceId };
  const state = useExplained(level);
  if (!window.strukt) return null;
  return (
    <div className={styles.spaceSettings}>
      <EditorLayerRows level={level} />
      <CatalogRows
        entries={SETTINGS_CATALOG.filter((x) => SPACE_KEYS.includes(x.key))}
        level={level}
        state={state}
      />
    </div>
  );
}
