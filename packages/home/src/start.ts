/**
 * Starting work from chat (D12.3): which project you mean, whether a ticket was mentioned,
 * which open spaces touch the same thing (and so should be stacked on), all worked out here
 * so the Ready to create card is the same whatever model Home runs on.
 */
import type { ProjectSummary } from '@strukt/core';
import type { Space } from '@strukt/db';
import { basename } from 'node:path';

const STOP = new Set(
  'a an the and or to of in on for with from into at by is it this that be as add make fix start working work new let lets please page app should we our my me'.split(
    ' ',
  ),
);

/** Lowercase words of two letters or more (stop words left out), split on anything that isn't a letter or digit. */
export function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2 && !STOP.has(w));
}

export interface ProjectMatch {
  project: ProjectSummary;
  score: number;
}

/**
 * Scores each project against what you wrote: its name, its repo's folder name and its app
 * folder. "harbor web" matches the `web` app of the `harbor` repo best.
 */
export function rankProjects(text: string, projects: readonly ProjectSummary[]): ProjectMatch[] {
  const words = new Set(wordsOf(text));
  const lower = text.toLowerCase();
  return projects
    .map((project) => {
      const repo = basename(project.repoPath).toLowerCase();
      const name = project.name.toLowerCase();
      const app = project.appPath === '.' ? '' : project.appPath.toLowerCase();
      let score = 0;
      if (words.has(name)) score += 3;
      else if (name.length >= 3 && lower.includes(name)) score += 2;
      if (repo !== name && (words.has(repo) || (repo.length >= 3 && lower.includes(repo)))) score += 2;
      if (app && lower.includes(app)) score += 2;
      for (const part of app.split('/').filter(Boolean)) if (words.has(part) && part !== name) score += 1;
      // A whole-repo project is a weaker match than one of its apps named alongside it.
      if (project.appPath === '.' && score > 0) score -= 0.5;
      return { project, score };
    })
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score);
}

export type ProjectResolution =
  | { kind: 'found'; project: ProjectSummary; alternatives: ProjectSummary[] }
  | { kind: 'ambiguous'; candidates: ProjectSummary[] }
  | { kind: 'none'; projects: ProjectSummary[] };

/** The project you mean, or the candidates to ask about. */
export function resolveProject(
  text: string,
  projects: readonly ProjectSummary[],
  hint?: string,
): ProjectResolution {
  if (projects.length === 1) return { kind: 'found', project: projects[0]!, alternatives: [] };
  const byId = hint ? projects.find((p) => p.id === hint) : undefined;
  if (byId) return { kind: 'found', project: byId, alternatives: [] };
  const ranked = rankProjects(hint ? `${hint} ${text}` : text, projects);
  if (!ranked.length) return { kind: 'none', projects: [...projects] };
  const [best, second] = ranked;
  if (second && second.score === best!.score)
    return {
      kind: 'ambiguous',
      candidates: ranked.filter((m) => m.score === best!.score).map((m) => m.project),
    };
  return { kind: 'found', project: best!.project, alternatives: ranked.slice(1, 3).map((m) => m.project) };
}

/** A tracker key mentioned in what you wrote ("ORD-14"), if any. Home looks one up only then. */
export function mentionedTicket(text: string): string | null {
  return /\b([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/.exec(text)?.[1] ?? null;
}

/** Space statuses that can still be stacked on. */
const OPEN: Space['status'][] = [
  'setting_up',
  'ready',
  'working',
  'waiting',
  'paused',
  'in_review',
  'blocked',
];

export interface RelatedSpace {
  space: Space;
  score: number;
  /** In plain words, why it is related. */
  reason: string;
  /** Files of yours that both touch. */
  files: string[];
}

/**
 * Open spaces in the same project that touch the same thing: files named in the request or the
 * brief that the space changed, and shared words in titles and branches.
 */
export function relatedSpaces(
  text: string,
  project: ProjectSummary,
  spaces: readonly Space[],
  filesOf: (spaceId: string) => string[],
): RelatedSpace[] {
  const words = new Set(wordsOf(text));
  const lower = text.toLowerCase();
  const out: RelatedSpace[] = [];
  for (const space of spaces) {
    if (space.projectId !== project.id || !OPEN.includes(space.status)) continue;
    const files = filesOf(space.id).filter((f) => {
      const name = basename(f).toLowerCase();
      const stem = name.replace(/\.[a-z0-9]+$/, '');
      return lower.includes(f.toLowerCase()) || lower.includes(name) || (stem.length >= 4 && words.has(stem));
    });
    const shared = [...new Set([...wordsOf(space.title), ...wordsOf(space.branch)])].filter(
      (w) => w.length >= 4 && words.has(w),
    );
    const score = files.length * 3 + shared.length;
    if (score < 2) continue;
    out.push({
      space,
      score,
      files,
      reason: files.length
        ? `"${space.title}" is changing ${files.map((f) => basename(f)).join(', ')} too.`
        : `"${space.title}" works on ${shared.join(', ')} too.`,
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** A short title from the request, when Home gives none: its first clause, capitalised. */
export function titleFrom(request: string): string {
  const after = request.includes(':') ? request.slice(request.indexOf(':') + 1) : request;
  const first = after.split(/[.\n]/)[0]!.trim().replace(/\s+/g, ' ');
  const t = first.length > 60 ? `${first.slice(0, 59)}…` : first;
  return t ? t[0]!.toUpperCase() + t.slice(1) : 'New work';
}
