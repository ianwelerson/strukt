import { git, gitCapped } from './run';

export interface BoundedDiffOptions {
  /** The most diff text to return, in bytes. */
  maxBytes: number;
  /** A file whose new (or, deleted, old) version is bigger than this is left out. 1 MB. */
  maxFileBytes?: number;
  /** A file with more changed lines than this is left out. 5000. */
  maxFileLines?: number;
}

export interface LeftOutFile {
  path: string;
  /** Lines added and removed; null for binary files. */
  added: number | null;
  deleted: number | null;
  bytes: number | null;
  why: 'binary' | 'large';
}

export interface BoundedDiff {
  /** The unified diff of the files that fit, in path order. */
  text: string;
  /** Files left out because they are binary or too big (lockfiles, generated or minified code). */
  leftOut: LeftOutFile[];
  /** Files that didn't fit in `maxBytes` (the diff stops before or inside the first of them). */
  cut: string[];
}

const ZERO = /^0+$/;
const BATCH = 100;

/**
 * The diff between two commits, built to a size: git lists the changed files first (paths,
 * line counts and blob sizes, which stay small), files that are binary or too big are left out
 * with their counts, and the rest is diffed in batches, reading no more than `maxBytes` in all.
 * A PR with a huge generated file still gets the diff of everything else.
 */
export async function boundedDiff(
  cwd: string,
  from: string,
  to: string,
  options: BoundedDiffOptions,
): Promise<BoundedDiff> {
  const maxFileBytes = options.maxFileBytes ?? 1024 * 1024;
  const maxFileLines = options.maxFileLines ?? 5000;
  const [numstat, raw] = await Promise.all([
    git(['diff', '--numstat', '-z', '--no-renames', from, to, '--'], { cwd }),
    git(['diff', '--raw', '-z', '--no-renames', '--no-abbrev', from, to, '--'], { cwd }),
  ]);
  const lines = new Map<string, { added: number | null; deleted: number | null }>();
  for (const record of numstat.split('\0').filter(Boolean)) {
    const [a, d, ...rest] = record.split('\t');
    lines.set(rest.join('\t'), {
      added: a === '-' ? null : Number(a),
      deleted: d === '-' ? null : Number(d),
    });
  }
  // `:<mode> <mode> <old> <new> <status>\0<path>\0`
  const blobs = new Map<string, string>();
  const parts = raw.split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i]!.split(' ');
    const path = parts[i + 1]!;
    const [oldSha, newSha] = [meta[2], meta[3]];
    const sha = newSha && !ZERO.test(newSha) ? newSha : oldSha;
    if (path && sha && !ZERO.test(sha)) blobs.set(path, sha);
  }
  const sizes = new Map<string, number>();
  if (blobs.size) {
    const out = await git(['cat-file', '--batch-check=%(objectname) %(objectsize)'], {
      cwd,
      input: [...new Set(blobs.values())].join('\n') + '\n',
    });
    for (const line of out.split('\n')) {
      const [sha, size] = line.split(' ');
      if (sha && size && /^\d+$/.test(size)) sizes.set(sha, Number(size));
    }
  }

  const leftOut: LeftOutFile[] = [];
  const keep: string[] = [];
  for (const path of [...lines.keys()].sort()) {
    const { added, deleted } = lines.get(path)!;
    const sha = blobs.get(path);
    const bytes = sha ? (sizes.get(sha) ?? null) : null;
    if (added === null || deleted === null) leftOut.push({ path, added, deleted, bytes, why: 'binary' });
    else if (added + deleted > maxFileLines || (bytes ?? 0) > maxFileBytes)
      leftOut.push({ path, added, deleted, bytes, why: 'large' });
    else keep.push(path);
  }

  let text = '';
  const cut: string[] = [];
  for (let i = 0; i < keep.length; i += BATCH) {
    const batch = keep.slice(i, i + BATCH);
    const room = options.maxBytes - Buffer.byteLength(text);
    if (room <= 0) {
      cut.push(...keep.slice(i));
      break;
    }
    const { stdout, truncated } = await gitCapped(
      ['diff', '--no-renames', from, to, '--', ...batch.map((p) => `:(literal)${p}`)],
      { cwd, maxBytes: room },
    );
    text += stdout;
    if (truncated) {
      // The file the cut fell in, and every one after it.
      const lastHeader = [...stdout.matchAll(/^diff --git a\/(.+?) b\//gm)].pop()?.[1];
      const at = lastHeader ? keep.indexOf(lastHeader) : i;
      cut.push(...keep.slice(at >= 0 ? at : i));
      break;
    }
  }
  return { text, leftOut, cut };
}
