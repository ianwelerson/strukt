/**
 * The editor's version pin. The workbench (monaco-vscode-api) and the REH server must agree on
 * the VS Code commit: the server refuses a client whose commit differs. VSCodium publishes no
 * build for every VS Code release, so Strukt pins the nearest VSCodium REH and rewrites its
 * product.json commit to the workbench's (see docs/decisions/0004-editor-frame.md).
 *
 * Bump these together, then rerun the spike (apps/editor-frame/spike).
 */
export interface RehBuild {
  readonly url: string;
  readonly sha256: string;
}

export interface EditorPin {
  /** @codingame/monaco-vscode-api version the editor frame is built with. */
  readonly workbenchVersion: string;
  /** VS Code release that version is built from. */
  readonly vscodeVersion: string;
  /** VS Code commit the workbench announces in the REH handshake. */
  readonly commit: string;
  readonly reh: {
    readonly product: 'VSCodium';
    readonly version: string;
    readonly builds: Readonly<Record<'arm64' | 'x64', RehBuild>>;
  };
}

const RELEASES = 'https://github.com/VSCodium/vscodium/releases/download';

export const EDITOR_PIN: EditorPin = {
  workbenchVersion: '38.1.3',
  vscodeVersion: '1.142.0',
  commit: 'd956e8a6ac5d904486557eea07e1d6bd62a4d36f',
  reh: {
    product: 'VSCodium',
    version: '1.143.17232',
    builds: {
      arm64: {
        url: `${RELEASES}/1.143.17232/vscodium-reh-darwin-arm64-1.143.17232.tar.gz`,
        sha256: 'b1bd3cf61c96adc18699bda6fb4ced8d92deabf0b49e71ec0f8f5a42aac1278d',
      },
      x64: {
        url: `${RELEASES}/1.143.17232/vscodium-reh-darwin-x64-1.143.17232.tar.gz`,
        sha256: 'e6b3c23e3cc43964bc7e73352c5122db918fc09aaea00c176e5e87f6b0692621',
      },
    },
  },
};

/** Open VSX: the only extension gallery Strukt uses (Marketplace terms forbid non-Microsoft products). */
export const OPEN_VSX = {
  serviceUrl: 'https://open-vsx.org/vscode/gallery',
  itemUrl: 'https://open-vsx.org/vscode/item',
  resourceUrlTemplate: 'https://open-vsx.org/vscode/unpkg/{publisher}/{name}/{version}/{path}',
  extensionUrlTemplate: 'https://open-vsx.org/vscode/gallery/{publisher}/{name}/latest',
  latestUrlTemplate: 'https://open-vsx.org/vscode/gallery/{publisher}/{name}/latest',
  controlUrl: '',
  nlsBaseUrl: '',
} as const;

/** Open VSX's REST API, for checking which of your extensions it has. */
export const OPEN_VSX_API = 'https://open-vsx.org/api';
