// The local (in-page) extension host: the built-in extension runs in it.
import '@codingame/monaco-vscode-extension-api/localExtensionHost';
import { ExtensionHostKind, registerExtension } from '@codingame/monaco-vscode-api/extensions';
import type { IExtensionManifest } from '@codingame/monaco-vscode-api/extensions';
import {
  activate,
  createChannel,
  MANIFEST,
  type AiHunks,
  type StruktChannel,
  type VsCode,
} from '@strukt/strukt-vscode';

/**
 * The built-in strukt-vscode extension. It runs in this frame's own (local) extension host, so
 * its channel to Strukt is this frame's link to the app window: requests go to the parent page,
 * answers are taken only from it. No token reaches the extension.
 */
export function registerStruktExtension(): {
  start(options: { folder: string; onChanges?: (changes: AiHunks) => void }): Promise<StruktChannel>;
} {
  const registered = registerExtension(
    MANIFEST as unknown as IExtensionManifest,
    ExtensionHostKind.LocalProcess,
    {
      system: true,
    },
  );
  return {
    async start({ folder, onChanges }) {
      const channel = createChannel({
        // Requests carry no secrets; only the parent (the app window) can embed this frame.
        post: (message) => window.parent.postMessage(message, '*'),
        subscribe: (handler) => {
          const onMessage = (event: MessageEvent) => {
            if (event.source === window.parent) handler(event.data);
          };
          window.addEventListener('message', onMessage);
          return () => window.removeEventListener('message', onMessage);
        },
      });
      await registered.whenReady();
      const api = (await registered.getApi()) as unknown as VsCode;
      activate(api, channel, { folder, ...(onChanges ? { onChanges } : {}) });
      return channel;
    },
  };
}
