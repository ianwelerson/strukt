/**
 * Shapes the project page (D18) shares between the engine and the renderer. Browser-safe.
 */

/** The project page's tabs, as the sidebar and links open them. */
export const PROJECT_TABS = ['overview', 'chat', 'dashboards', 'connections'] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];

/**
 * What the Overview's "Saved in the repo" tile shows about a project's `.strukt/` folder.
 * The repo config feature (D18.1) reports it; until then the tile says nothing is known.
 */
export interface SavedInRepoState {
  /** `clean`: what is in the repo matches this Mac. `changes`: some config is only here. */
  state: 'clean' | 'changes' | 'not_set_up';
  /** Files under `.strukt/` that differ from the repo, relative to it ("mcp.json"). */
  changed: string[];
  /** The branch the last commit of config went to, when Strukt made it. */
  committedOn: string | null;
  committedAt: number | null;
  /** The repo's open config space, where these changes collect (ADR 0044). Older engines leave it out. */
  configSpace?: { id: string; title: string } | null;
}
