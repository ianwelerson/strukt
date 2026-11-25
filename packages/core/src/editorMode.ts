/**
 * Whether a space gets the editor (ADR 0035). `editor.mode` layers like every setting (app <
 * project < space): Off opens spaces in AI mode and starts no editor server or frame for them.
 * Auto behaves as On; the API suggests Off when the project's languages have no editor tooling,
 * and remembers here when you dismissed that suggestion.
 */
import { editorOffDismissed, eq, type Database } from '@strukt/db';
import { z } from 'zod';
import type { EditorMode, SettingsService } from './settings';

export const EditorModeInput = z
  .object({ projectId: z.string().min(1).optional(), spaceId: z.string().min(1).optional() })
  .refine((x) => x.projectId || x.spaceId, 'Name a project or a space.');

export const EditorProjectInput = z.object({ projectId: z.string().min(1) });

/** What a space shows when its editor is off, and what `editor.open` refuses with. */
export const EDITOR_OFF_REASON = 'Editor off for this project';

export function createEditorMode(database: Database, settings: SettingsService) {
  const { db } = database;
  return {
    /** The `editor.mode` a space or project uses, after every level. */
    mode(input: z.input<typeof EditorModeInput>): EditorMode {
      const { projectId, spaceId } = EditorModeInput.parse(input);
      return settings.get({ ...(projectId ? { projectId } : {}), ...(spaceId ? { spaceId } : {}) })[
        'editor.mode'
      ];
    },
    /** True when the editor is off: Off only. Auto never turns it off on its own. */
    off(input: z.input<typeof EditorModeInput>): boolean {
      return this.mode(input) === 'off';
    },
    /** Whether you dismissed the suggestion to turn this project's editor off. */
    dismissed(projectId: string): boolean {
      return Boolean(
        db.select().from(editorOffDismissed).where(eq(editorOffDismissed.projectId, projectId)).get(),
      );
    },
    /** Keeps the suggestion away for this project. */
    dismiss(input: z.input<typeof EditorProjectInput>): { dismissed: true } {
      const { projectId } = EditorProjectInput.parse(input);
      db.insert(editorOffDismissed).values({ projectId }).onConflictDoNothing().run();
      return { dismissed: true };
    },
  };
}

export type EditorModeService = ReturnType<typeof createEditorMode>;
