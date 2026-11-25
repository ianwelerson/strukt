/**
 * Attachments (D5.7): files you add to a message are copied into the space's notes folder
 * (`.strukt/local/attachments/`, kept out of git), and the message tells the agent where they are.
 * Briefs keep theirs in Strukt's data folder until their space exists, then copy them over.
 */
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { linkFree, StruktError } from '@strukt/shared';

/**
 * The attachments folder, made if needed. Refused when the agent made any part of it a link,
 * checked before and after making it (D19.4).
 */
async function attachmentsDir(worktree: string): Promise<string> {
  const dir = path.join(worktree, ATTACHMENTS_DIR);
  const check = () => {
    if (!linkFree(worktree, dir))
      throw new StruktError(
        'CONFLICT',
        "The space's attachments folder is a link, so Strukt won't write through it.",
      );
  };
  check();
  await mkdir(dir, { recursive: true });
  check();
  return dir;
}

export const ATTACHMENTS_DIR = '.strukt/local/attachments';
/** Largest file one attachment may be. */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/** A file name that is safe in any folder: no separators, no leading dots, at most 120 chars. */
export function safeFileName(name: string): string {
  const base = path.basename(name.replace(/\\/g, '/'));
  const clean = base
    .replace(/[^\w.\- ()]+/g, '-')
    .replace(/^[.\s-]+/, '')
    .slice(-120)
    .trim();
  return clean || 'attachment';
}

/** `name.ext`, then `name (2).ext`… whichever is free in `dir`. */
async function freeName(dir: string, name: string): Promise<string> {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 1000; i++) {
    const candidate = i === 1 ? name : `${stem} (${i})${ext}`;
    const taken = await stat(path.join(dir, candidate)).then(
      () => true,
      () => false,
    );
    if (!taken) return candidate;
  }
  throw new StruktError('CONFLICT', 'Too many attachments share that name.');
}

/** Saves one file into a folder; returns its name there. */
export async function saveFile(dir: string, name: string, data: Uint8Array): Promise<string> {
  if (data.byteLength > MAX_ATTACHMENT_BYTES)
    throw new StruktError('INVALID_INPUT', 'Attachments can be up to 20 MB each.');
  await mkdir(dir, { recursive: true });
  const file = await freeName(dir, safeFileName(name));
  await writeFile(path.join(dir, file), data, { flag: 'wx' });
  return file;
}

/** Saves a file into a space's attachments; returns its path relative to the space's folder. */
export async function saveAttachment(worktree: string, name: string, data: Uint8Array): Promise<string> {
  const file = await saveFile(await attachmentsDir(worktree), name, data);
  return `${ATTACHMENTS_DIR}/${file}`;
}

/** Copies files (a brief's) into a space's attachments; returns their paths in the space. */
export async function copyAttachments(worktree: string, files: readonly { name: string; path: string }[]) {
  const dir = await attachmentsDir(worktree);
  const out: string[] = [];
  for (const f of files) {
    const name = await freeName(dir, safeFileName(f.name));
    await copyFile(f.path, path.join(dir, name));
    out.push(`${ATTACHMENTS_DIR}/${name}`);
  }
  return out;
}

/** Whether a path names a file in a space's attachments folder. */
export const isAttachmentPath = (p: string) =>
  p.startsWith(`${ATTACHMENTS_DIR}/`) &&
  !p.slice(ATTACHMENTS_DIR.length + 1).includes('/') &&
  !p.split('/').some((x) => x === '..' || x === '.' || x === '');

/** The lines a message gets for its attachments. */
export function attachmentLines(paths: readonly string[]): string {
  if (!paths.length) return '';
  return [`Attached (in this space's folder):`, ...paths.map((p) => `- ${p}`)].join('\n');
}
