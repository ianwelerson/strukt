/**
 * What's new: after an update, and on the first launch of a version, the window shows that
 * version's release notes once. The notes come from the update itself when this app downloaded
 * it; otherwise the window uses the CHANGELOG bundled with the build (unsigned test builds have
 * no updater, so that is their only path). A small record in the app's data folder remembers the
 * last version shown and the notes of a downloaded update.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { WhatsNew } from '@strukt/shared';

export interface WhatsNewRecord {
  /** The last version whose notes were shown, or that was installed fresh. */
  seen?: string;
  /** The notes of the update downloaded last, for when it is running. */
  downloaded?: { version: string; notes: string };
}

const MAX_NOTES = 20_000;

/** Release notes as plain markdown: feeds can send HTML, which is never rendered. */
export const cleanNotes = (notes: string) =>
  notes
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|h\d)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_NOTES);

/**
 * What the window shows at launch. A fresh install shows nothing (setup comes first) and
 * remembers its version; a new version shows its notes once.
 */
export function onLaunch(
  record: WhatsNewRecord,
  current: string,
): { whatsNew: WhatsNew; record: WhatsNewRecord } {
  const notes = record.downloaded?.version === current ? record.downloaded.notes : null;
  const show = record.seen !== undefined && record.seen !== current;
  return {
    whatsNew: { version: current, notes, show },
    record: { ...record, seen: current },
  };
}

/** Keeps a downloaded update's notes for the launch that runs it. */
export const onDownloaded = (record: WhatsNewRecord, version: string, notes: string): WhatsNewRecord => ({
  ...record,
  downloaded: { version: version.replace(/^(mac-)?v/, ''), notes: cleanNotes(notes) },
});

export function readRecord(file: string): WhatsNewRecord {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const d = raw.downloaded as Record<string, unknown> | undefined;
    return {
      ...(typeof raw.seen === 'string' ? { seen: raw.seen } : {}),
      ...(d && typeof d.version === 'string' && typeof d.notes === 'string'
        ? { downloaded: { version: d.version, notes: cleanNotes(d.notes) } }
        : {}),
    };
  } catch {
    return {};
  }
}

export function writeRecord(file: string, record: WhatsNewRecord): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(record));
  renameSync(`${file}.tmp`, file);
}

/** The launch's What's new, shown once: later reads (Settings) get the notes without `show`. */
export function createWhatsNew(file: string, current: string) {
  let record = readRecord(file);
  const launch = onLaunch(record, current);
  record = launch.record;
  let shown = false;
  try {
    writeRecord(file, record);
  } catch {
    // Without a writable data folder it shows again next launch; nothing else depends on it.
  }
  return {
    read(): WhatsNew {
      const out = { ...launch.whatsNew, show: launch.whatsNew.show && !shown };
      shown = true;
      return out;
    },
    downloaded(version: string, notes: string) {
      record = onDownloaded(record, version, notes);
      try {
        writeRecord(file, record);
      } catch {
        // The bundled notes cover it.
      }
    },
  };
}
