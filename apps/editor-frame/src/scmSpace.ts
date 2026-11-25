/**
 * Source Control in a space, without the workbench: how the space's repository is named, and
 * which git commands Strukt takes over so pushing follows its own flow.
 */

/** The source control id an older strukt-vscode registered for the AI's changes. */
export const AI_SCM_ID = 'strukt-ai';

/** The space on screen: its folder, title and branch. */
export interface ScmSpace {
  folder: string;
  title?: string;
  branch?: string;
}

/**
 * A source control's id is `scm<handle>`, and each extension host numbers its handles from 0.
 * A source control from the frame's own extension host and git (in the server's) both took
 * `scm0`: whichever came second was refused. Any provider from this frame gets an id of its own.
 */
export function aiScmId(provider: { id: string; providerId: string }): string {
  return provider.providerId === AI_SCM_ID ? `${AI_SCM_ID}-${provider.id}` : provider.id;
}

const trim = (path: string) => (path.endsWith('/') ? path.slice(0, -1) : path);

/**
 * The name Source Control shows for a repository. git names it by its folder, and a space's
 * folder is a generated one (`strukt-config-mhx…`). The space's own repository is named by
 * its title instead; git shows its branch beside it. Other repositories keep their names.
 */
export function repositoryName(
  provider: { providerId: string; rootUri?: { path: string } | undefined },
  on: ScmSpace | undefined,
): string | undefined {
  if (provider.providerId !== 'git' || !on?.title || !provider.rootUri) return undefined;
  const root = trim(provider.rootUri.path);
  const folder = trim(on.folder);
  // The worktree itself, or (an app of a monorepo) the repository the folder sits in.
  return folder === root || folder.startsWith(`${root}/`) ? on.title : undefined;
}

/**
 * git commands that send the branch somewhere. In a space they go through Strukt instead:
 * its push runs the checks first and opens or updates the PR, with its confirms.
 */
export const PUSH_COMMANDS: ReadonlySet<string> = new Set([
  'git.push',
  'git.pushForce',
  'git.pushTo',
  'git.pushToForce',
  'git.pushTags',
  'git.pushWithTags',
  'git.pushWithTagsForce',
  'git.pushRef',
  'git.publish',
  'git.sync',
  'git.syncRebase',
]);

/** git commands that commit and then push: the commit runs, then Strukt's flow takes over. */
export const COMMIT_THEN_PUSH: Readonly<Record<string, string>> = {
  'git.commitAndPush': 'git.commit',
  'git.commitStagedAndPush': 'git.commitStaged',
  'git.commitAllAndPush': 'git.commitAll',
  'git.commitAndSync': 'git.commit',
  'git.commitStagedAndSync': 'git.commitStaged',
  'git.commitAllAndSync': 'git.commitAll',
};

/** What the frame asks the app when you push from Source Control. */
export const SHIP_MESSAGE = 'strukt-editor-ship';

type Execute = (id: string, ...args: unknown[]) => Promise<unknown>;

/**
 * Wraps the workbench's command service so a push from Source Control (its buttons, menus,
 * the command palette or a key) goes to Strukt: the app runs its own flow (checks, push,
 * draft PR) with its confirms. "Commit and push" commits here first, then asks the app.
 */
export function shipThroughStrukt(execute: Execute, ask: (command: string) => void): Execute {
  return async (id, ...args) => {
    const commit = COMMIT_THEN_PUSH[id];
    if (commit) {
      const result = await execute(commit, ...args);
      ask(id);
      return result;
    }
    if (PUSH_COMMANDS.has(id)) {
      ask(id);
      return undefined;
    }
    return execute(id, ...args);
  };
}
