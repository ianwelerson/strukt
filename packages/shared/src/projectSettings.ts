/**
 * The project settings every Strukt product reads from a repo's `.strukt/project.json`, so the
 * Mac app and the host-app plugins read and write the same keys the same way. Settings live in the
 * file's `strukt` section (ADR 0012), the project's own fields (like its checks) in `project`.
 */
import {
  isPlainObject,
  readProjectConfig,
  writeProjectConfigSection,
  type ProjectConfigRef,
} from './struktFolder';

/** The project settings shared across products, with the shape each one holds. */
export interface SharedProjectSettings {
  /** The workflow new spaces follow. */
  'workflow.default': string;
  /** Most of the project's spaces working at once. 0 or missing: no limit of its own. */
  'queue.slots.perProject': number;
  /** Sub-agents at once in each of the project's spaces. 0 turns them off. */
  'ai.subAgents': number;
}
export type SharedProjectKey = keyof SharedProjectSettings;

/** Most a project may set for `queue.slots.perProject` and `ai.subAgents` (the settings schema's max). */
export const PER_PROJECT_SLOTS_MAX = 16;
const WORKFLOW_ID = /^[A-Za-z0-9_-]{1,64}$/;

const wholeRepo = (root: string): ProjectConfigRef => ({ root, appPath: '.' });

function valid<K extends SharedProjectKey>(key: K, v: unknown): SharedProjectSettings[K] | undefined {
  if (key === 'workflow.default')
    return (typeof v === 'string' && WORKFLOW_ID.test(v) ? v : undefined) as
      SharedProjectSettings[K] | undefined;
  return (
    typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= PER_PROJECT_SLOTS_MAX ? v : undefined
  ) as SharedProjectSettings[K] | undefined;
}

/** One shared setting of the repo's project, or undefined when it's missing or not valid. */
export function readProjectSetting<K extends SharedProjectKey>(
  root: string,
  key: K,
): SharedProjectSettings[K] | undefined {
  const section = readProjectConfig(wholeRepo(root)).strukt;
  return isPlainObject(section) ? valid(key, section[key]) : undefined;
}

/** Saves one shared setting, keeping every other key and section. `undefined` removes it. */
export function writeProjectSetting<K extends SharedProjectKey>(
  root: string,
  key: K,
  value: SharedProjectSettings[K] | undefined,
): void {
  if (value !== undefined && valid(key, value) === undefined)
    throw new Error(`That isn't a valid value for ${key}.`);
  const current = readProjectConfig(wholeRepo(root)).strukt;
  const next = { ...(isPlainObject(current) ? current : {}) };
  if (value === undefined) delete next[key];
  else next[key] = value;
  writeProjectConfigSection(wholeRepo(root), 'strukt', next);
}

/** The project's checks command (`project.commands.checks`), trimmed, or null when it has none. */
export function readChecksCommand(root: string): string | null {
  const project = readProjectConfig(wholeRepo(root)).project;
  const commands = isPlainObject(project) ? project.commands : undefined;
  const checks = isPlainObject(commands) ? commands.checks : undefined;
  return typeof checks === 'string' && checks.trim() ? checks.trim() : null;
}
