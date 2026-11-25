/**
 * Automatic model choice: which model and effort each kind of work starts on (ADR 0039).
 *
 * The rules describe the work, not model names. Every model carries a tier (small, balanced,
 * frontier, flagship) and a version, so when a provider ships a new model of a known tier, the
 * newest of that tier is picked with no change here. Providers that don't say tiers get their
 * default model, with the work's effort where the model takes one.
 *
 * The rules:
 * - Start everyday engineering on the frontier tier at medium effort. When unsure, that.
 * - Step down to balanced for well-scoped work and for chats, reviews and other repeated tasks.
 * - Step down to small for high-volume calls whose answers are easy to check (titles,
 *   summaries, sorting) and for sub-agents that only search, read and summarize.
 * - Step up to flagship for large refactors, migrations and work that leads many sub-agents.
 * - Raise effort before changing models. Past high, try the next tier up at a lower effort.
 * - A smaller model than planned starts one effort level higher, a bigger one a level lower.
 */
import { EFFORTS, MODEL_TIERS, type Effort, type ModelInfo, type ModelTier } from './agent';

/** The kinds of work Strukt starts an agent or a call for. */
export const WORKLOADS = [
  'space',
  'space_scoped',
  'space_large',
  'chat',
  'review',
  'subagent',
  'small',
] as const;
export type Workload = (typeof WORKLOADS)[number];

export interface WorkloadProfile {
  /** The tier this work starts on. */
  tier: ModelTier;
  /** The effort it starts at. */
  effort: Effort;
  /** Shown in Settings, in plain words. */
  label: string;
  /** Why this tier, shown under the choice. */
  why: string;
}

export const WORKLOAD_PROFILES: Record<Workload, WorkloadProfile> = {
  space: {
    tier: 'frontier',
    effort: 'medium',
    label: 'Spaces',
    why: 'Everyday engineering and debugging start here.',
  },
  space_scoped: {
    tier: 'balanced',
    effort: 'medium',
    label: 'Small items',
    why: 'Items estimated 2 or less: well-scoped fixes and changes.',
  },
  space_large: {
    tier: 'flagship',
    effort: 'medium',
    label: 'Large items',
    why: 'Items estimated 5 or more, refactors and migrations.',
  },
  chat: {
    tier: 'balanced',
    effort: 'medium',
    label: 'Home and project chats',
    why: 'Quick replies you wait for.',
  },
  review: {
    tier: 'balanced',
    effort: 'medium',
    label: 'Reviews',
    why: 'Repeated reading and judging of a change.',
  },
  subagent: {
    tier: 'small',
    effort: 'medium',
    label: 'Sub-agents that search and read',
    why: 'Finding files and reading logs, where a wrong answer is easy to spot.',
  },
  small: {
    tier: 'small',
    effort: 'medium',
    label: 'Titles, summaries and sorting',
    why: 'Short, high-volume calls.',
  },
};

/** A model and effort for one kind of work, and why. */
export interface ModelRoute {
  model: string;
  effort?: Effort;
  workload: Workload;
  /** The tier it planned on, and the tier it got (they differ when a tier has no model). */
  planned: ModelTier;
  tier: ModelTier | null;
}

const tierRank = (t: ModelTier) => MODEL_TIERS.indexOf(t);
const effortRank = (e: Effort) => EFFORTS.indexOf(e);

/** One effort level up or down, kept between low and the given ceiling. */
function shiftEffort(e: Effort, by: number, ceiling: Effort = 'max'): Effort {
  const i = Math.max(0, Math.min(effortRank(ceiling), effortRank(e) + by));
  return EFFORTS[i]!;
}

/** The effort a model takes nearest to the one wanted; undefined when it takes none. */
export function nearestEffort(model: ModelInfo, wanted: Effort): Effort | undefined {
  if (!model.efforts.length) return undefined;
  if (model.efforts.includes(wanted)) return wanted;
  const w = effortRank(wanted);
  return [...model.efforts].sort((a, b) => Math.abs(effortRank(a) - w) - Math.abs(effortRank(b) - w))[0];
}

/** The newest model of a tier: highest version, then the provider's default. */
function newestOf(models: readonly ModelInfo[], tier: ModelTier): ModelInfo | undefined {
  return models
    .filter((m) => m.tier === tier)
    .sort(
      (a, b) =>
        (b.version ?? 0) - (a.version ?? 0) || Number(b.default ?? false) - Number(a.default ?? false),
    )[0];
}

/**
 * The model and effort a kind of work starts on, from the models a provider offers now. Null
 * only when it offers none. With no tier known, the provider's default model at the work's
 * effort.
 */
export function routeModel(workload: Workload, models: readonly ModelInfo[]): ModelRoute | null {
  if (!models.length) return null;
  const profile = WORKLOAD_PROFILES[workload];
  const tiered = models.filter((m) => m.tier);
  if (!tiered.length) {
    const m = models.find((x) => x.default) ?? models[0]!;
    const effort = nearestEffort(m, profile.effort);
    return { model: m.id, ...(effort ? { effort } : {}), workload, planned: profile.tier, tier: null };
  }
  const want = tierRank(profile.tier);
  // The nearest tier that has a model. On a tie, the bigger one: when unsure, the stronger model.
  const tiers = [...new Set(tiered.map((m) => m.tier!))].sort((a, b) => {
    const d = Math.abs(tierRank(a) - want) - Math.abs(tierRank(b) - want);
    return d || tierRank(b) - tierRank(a);
  });
  const tier = tiers[0]!;
  const m = newestOf(tiered, tier)!;
  // A smaller model than planned thinks a level longer (up to high); a bigger one a level less.
  const step = tierRank(tier) - want;
  const wanted =
    step < 0
      ? shiftEffort(profile.effort, 1, 'high')
      : step > 0
        ? shiftEffort(profile.effort, -1)
        : profile.effort;
  const effort = nearestEffort(m, wanted);
  return { model: m.id, ...(effort ? { effort } : {}), workload, planned: profile.tier, tier };
}

/**
 * One step up when the result isn't good enough: effort first, up to high. Past high, the next
 * tier up at medium. Null when there is nowhere higher to go.
 */
export function stepUp(
  current: { model: string; effort?: Effort | undefined },
  models: readonly ModelInfo[],
): { model: string; effort?: Effort } | null {
  const m = models.find((x) => x.id === current.model);
  if (!m) return null;
  const effort = current.effort ?? m.defaultEffort;
  if (effort && effortRank(effort) < effortRank('high')) {
    const next = nearestEffort(m, shiftEffort(effort, 1));
    if (next && next !== effort) return { model: m.id, effort: next };
  }
  if (!m.tier) return null;
  for (const t of MODEL_TIERS.slice(tierRank(m.tier) + 1)) {
    const up = newestOf(models, t);
    if (up) {
      const e = nearestEffort(up, 'medium');
      return { model: up.id, ...(e ? { effort: e } : {}) };
    }
  }
  return null;
}

/** What Strukt knows about a space's work item, for picking its workload. */
export interface WorkSize {
  estimate?: number | null;
  labels?: readonly string[];
}

const LARGE_WORDS = /\b(refactor|migrat\w*|architecture|rewrite|re-?platform)\b/i;

/** A space's workload from its work item: large, scoped or everyday. */
export function spaceWorkload(size: WorkSize | null | undefined): Workload {
  if (!size) return 'space';
  if ((size.estimate ?? 0) >= 5 || size.labels?.some((l) => LARGE_WORDS.test(l))) return 'space_large';
  if (size.estimate != null && size.estimate > 0 && size.estimate <= 2) return 'space_scoped';
  return 'space';
}
