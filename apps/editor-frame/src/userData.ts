import { getService, IFileService } from '@codingame/monaco-vscode-api';
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import {
  getUserConfiguration,
  initUserConfiguration,
  onUserConfigurationChange,
  updateUserConfiguration,
} from '@codingame/monaco-vscode-configuration-service-override';
import { VSBuffer } from '@codingame/monaco-vscode-api/vscode/vs/base/common/buffer';
import {
  defaultUserKeybindindsFile,
  initUserKeybindings,
  updateUserKeybindings,
} from '@codingame/monaco-vscode-keybindings-service-override';
import {
  SNIPPET_NAME,
  USER_FILE_MESSAGE,
  USER_SNIPPET_MESSAGE,
  type UserData,
  type UserFile,
  type UserFileMessage,
  type UserSnippetMessage,
} from '@strukt/editor/workbench';

/**
 * Your editor settings, keybindings and snippets are one set for every space, kept by the
 * daemon. The frame writes them into the workbench's user data before it starts, tells the
 * app when you change settings or keybindings here, and takes changes made in other spaces.
 */
const last: Record<UserFile, string | null> = { settings: null, keybindings: null };

/** Before `initialize()`: the workbench starts with your files. */
export async function initUserData(data: UserData | undefined): Promise<void> {
  if (!data) return;
  last.settings = data.settings;
  last.keybindings = data.keybindings;
  await initUserConfiguration(data.settings);
  await initUserKeybindings(data.keybindings);
  snippets = data.snippets;
}

let snippets: Record<string, string> = {};
/** Snippet files as this frame last wrote or reported them, so changes don't bounce back. */
const lastSnippet = new Map<string, string | null>();
const SNIPPETS_PATH = '/User/snippets/';
const snippetUri = (name: string) => URI.from({ scheme: 'vscode-userdata', path: `${SNIPPETS_PATH}${name}` });

/**
 * After `initialize()`: your snippet files. Written through the file service, which makes the
 * snippets folder (the in-memory user data has none before the workbench starts).
 */
export async function writeSnippets(): Promise<void> {
  const files = await getService(IFileService);
  for (const [name, content] of Object.entries(snippets)) {
    lastSnippet.set(name, content);
    await files.writeFile(snippetUri(name), VSBuffer.fromString(content));
  }
}

/** A snippet file from another space: written (or deleted) here without telling the app again. */
export async function applySnippet(name: string, content: string | null): Promise<void> {
  if (!SNIPPET_NAME.test(name) || lastSnippet.get(name) === content) return;
  lastSnippet.set(name, content);
  const files = await getService(IFileService);
  if (content === null) await files.del(snippetUri(name)).catch(() => undefined);
  else await files.writeFile(snippetUri(name), VSBuffer.fromString(content));
}

/** A change from another space: applied here without telling the app again. */
export async function applyUserFile(file: UserFile, content: string): Promise<void> {
  if (last[file] === content) return;
  last[file] = content;
  if (file === 'settings') await updateUserConfiguration(content);
  else await updateUserKeybindings(content);
}

/** After `initialize()`: reports your own changes to the app (only to the parent page). */
export async function shareUserData(): Promise<void> {
  if (window.parent === window) return;
  const send = (file: UserFile, content: string) => {
    if (last[file] === content) return;
    last[file] = content;
    const message: UserFileMessage = { type: USER_FILE_MESSAGE, file, content };
    window.parent.postMessage(message, '*');
  };
  onUserConfigurationChange(() => {
    void getUserConfiguration().then((content) => send('settings', content));
  });
  const files = await getService(IFileService);
  // Snippet files you make, change or delete here (Configure Snippets) go to every space.
  const sendSnippet = (name: string, content: string | null) => {
    if (lastSnippet.get(name) === content) return;
    lastSnippet.set(name, content);
    const message: UserSnippetMessage = { type: USER_SNIPPET_MESSAGE, name, content };
    window.parent.postMessage(message, '*');
  };
  files.onDidFilesChange((event) => {
    for (const resource of [...event.rawAdded, ...event.rawUpdated, ...event.rawDeleted]) {
      if (resource.scheme !== 'vscode-userdata' || !resource.path.startsWith(SNIPPETS_PATH)) continue;
      const name = resource.path.slice(SNIPPETS_PATH.length);
      if (!SNIPPET_NAME.test(name)) continue;
      void files
        .readFile(resource)
        .then((content) => sendSnippet(name, content.value.toString()))
        .catch(() => sendSnippet(name, null));
    }
  });
  files.onDidFilesChange((event) => {
    if (!event.contains(defaultUserKeybindindsFile)) return;
    void files
      .readFile(defaultUserKeybindindsFile)
      .then((content) => send('keybindings', content.value.toString()))
      .catch(() => undefined);
  });
}
