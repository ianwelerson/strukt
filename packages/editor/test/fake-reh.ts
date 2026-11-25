import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { EDITOR_PIN, type EditorPin } from '../src/pin';

const fixture = new URL('./fixtures/fake-server-main.js', import.meta.url);

/** A folder laid out like a REH: `node`, `out/server-main.js`, `product.json`. */
export function makeFakeReh(dir: string, product: Record<string, unknown>): string {
  mkdirSync(join(dir, 'out'), { recursive: true });
  symlinkSync(process.execPath, join(dir, 'node'));
  copyFileSync(fixture, join(dir, 'out', 'server-main.js'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  writeFileSync(join(dir, 'product.json'), JSON.stringify(product, null, 2));
  return dir;
}

/** A pin whose REH is a fake tarball, plus the tarball's path. */
export function fakeRehArchive(): { pin: EditorPin; archive: string; work: string } {
  const work = mkdtempSync(join(tmpdir(), 'strukt-fake-reh-'));
  const src = makeFakeReh(join(work, 'src'), {
    nameShort: 'VSCodium',
    version: EDITOR_PIN.reh.version,
    commit: 'c'.repeat(40),
    updateUrl: 'https://example.invalid/update',
    extensionsGallery: { serviceUrl: 'https://example.invalid/gallery' },
  });
  const archive = join(work, 'reh.tar.gz');
  execFileSync('tar', ['-czf', archive, '-C', src, '.']);
  const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');
  const build = { url: 'https://example.invalid/reh.tar.gz', sha256 };
  const pin: EditorPin = { ...EDITOR_PIN, reh: { ...EDITOR_PIN.reh, builds: { arm64: build, x64: build } } };
  return { pin, archive, work };
}
