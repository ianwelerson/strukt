/**
 * Codex as an experimental integration (ADR 0034, D25): built only when its switch turns on, so
 * while it is off nothing runs `codex`. Its card lists its gaps from its capabilities.
 */
import type { ExperimentalProvider, ModelPrice, SecretSource } from '@strukt/providers';
import type { ShimCommand } from '@strukt/providers/host-endpoint';
import { CODEX_CAPABILITIES, codexManifest } from './profile';
import { createCodexProvider } from './provider';

export interface CodexDefinitionDeps {
  secrets: SecretSource;
  /** The program's full path when it was found, else `codex` on the PATH at start. */
  command?: string;
  baseEnv?: Readonly<Record<string, string | undefined>>;
  shim?: ShimCommand;
  clientVersion?: string;
  /** A model's price from the price list (D24.4). */
  price?: (model: string) => ModelPrice | undefined;
}

export function codexDefinition(deps: CodexDefinitionDeps): ExperimentalProvider<'agent'> {
  return {
    manifest: codexManifest(),
    capabilities: CODEX_CAPABILITIES,
    create: () =>
      createCodexProvider({
        secrets: deps.secrets,
        ...(deps.command ? { command: deps.command } : {}),
        ...(deps.baseEnv ? { baseEnv: deps.baseEnv } : {}),
        ...(deps.shim ? { shim: deps.shim } : {}),
        ...(deps.clientVersion ? { clientVersion: deps.clientVersion } : {}),
        ...(deps.price ? { price: deps.price } : {}),
      }),
  };
}
