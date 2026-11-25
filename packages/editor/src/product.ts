import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EDITOR_PIN, OPEN_VSX, type EditorPin } from './pin';

/** The subset of the REH's product.json Strukt reads or writes. */
export interface RehProduct {
  nameShort?: string;
  version?: string;
  commit?: string;
  quality?: string;
  extensionsGallery?: Record<string, string>;
  [key: string]: unknown;
}

/**
 * Rewrites a REH product.json for Strukt: the workbench's commit (or the handshake fails),
 * Open VSX as the only gallery, and no telemetry or update endpoints.
 */
export function patchProduct(product: RehProduct, pin: EditorPin = EDITOR_PIN): RehProduct {
  const next: RehProduct = { ...product, commit: pin.commit, extensionsGallery: { ...OPEN_VSX } };
  delete next.updateUrl;
  delete next.downloadUrl;
  next.enableTelemetry = false;
  return next;
}

export type InstallCheck =
  { ok: true; dir: string; version: string; commit: string } | { ok: false; reason: string };

/**
 * Checks an installed REH against the pin: the right VSCodium version, patched to the
 * workbench's commit, with its Node binary and entry point present.
 */
export function checkInstall(dir: string, pin: EditorPin = EDITOR_PIN): InstallCheck {
  const productFile = join(dir, 'product.json');
  if (!existsSync(productFile)) return { ok: false, reason: 'The editor server is not installed.' };
  let product: RehProduct;
  try {
    product = JSON.parse(readFileSync(productFile, 'utf8')) as RehProduct;
  } catch {
    return { ok: false, reason: "The editor server's product.json can't be read." };
  }
  if (product.version !== pin.reh.version) {
    return {
      ok: false,
      reason: `The editor server is ${String(product.version)}; Strukt needs ${pin.reh.version}.`,
    };
  }
  if (product.commit !== pin.commit) {
    return { ok: false, reason: "The editor server isn't set up for this workbench version." };
  }
  for (const file of ['node', join('out', 'server-main.js')]) {
    if (!existsSync(join(dir, file))) return { ok: false, reason: `The editor server is missing ${file}.` };
  }
  return { ok: true, dir, version: product.version, commit: product.commit };
}

/** Patches the product.json of the REH in `dir` in place. */
export function patchInstall(dir: string, pin: EditorPin = EDITOR_PIN): void {
  const file = join(dir, 'product.json');
  const product = JSON.parse(readFileSync(file, 'utf8')) as RehProduct;
  writeFileSync(file, `${JSON.stringify(patchProduct(product, pin), null, 2)}\n`);
}
