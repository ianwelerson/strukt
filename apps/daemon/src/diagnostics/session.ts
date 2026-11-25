import { DIAGNOSTICS_SESSION_SETTINGS, DIAGNOSTICS_SKILL, DIAGNOSTICS_SKILL_MD } from '@strukt/shared';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Writes a file only when its text changed, mode 0600. */
function put(file: string, text: string): void {
  try {
    if (readFileSync(file, 'utf8') === text) return;
  } catch {
    // Not there yet.
  }
  writeFileSync(file, text, { mode: 0o600 });
}

/**
 * The Claude session's folder (ADR 0033): `<data>/diagnostics/` with the skill under
 * `.claude/skills/` and settings that allow the three read commands and the findings file, and
 * keep the samples, the database and the logs out of reach. Written when recording starts; no
 * session runs until you start one.
 */
export function prepareSessionFolder(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const skillDir = join(dir, '.claude', 'skills', DIAGNOSTICS_SKILL);
  mkdirSync(skillDir, { recursive: true, mode: 0o700 });
  put(join(skillDir, 'SKILL.md'), DIAGNOSTICS_SKILL_MD);
  put(join(dir, '.claude', 'settings.json'), `${JSON.stringify(DIAGNOSTICS_SESSION_SETTINGS, null, 2)}\n`);
}
