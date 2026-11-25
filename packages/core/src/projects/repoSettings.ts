/**
 * Repo settings for a new project's repo: a few answers from you, a proposal from the small
 * model (or from rules when it can't answer), and each change applied only after you confirm it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { RepoChange, SmallModelProvider } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { z } from 'zod';

const RepoAnswers = z
  .object({
    team: z.enum(['solo', 'team']),
    flow: z.enum(['pr', 'direct']),
    visibility: z.enum(['private', 'public']),
    /** Logins to give push access. */
    people: z
      .array(
        z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9-]{1,39}$/),
      )
      .max(20)
      .default([]),
  })
  .strict();

export const ProposeRepoSettingsInput = z
  .object({ projectId: z.string().min(1), answers: RepoAnswers })
  .strict();

const Label = z.object({
  name: z.string().trim().min(1).max(50),
  color: z.string().regex(/^#?[0-9a-fA-F]{6}$/),
  description: z.string().max(100).optional(),
});
export const RepoChangeSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('description'),
      description: z.string().max(350),
      topics: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,49}$/)).max(20),
    })
    .strict(),
  z
    .object({
      kind: z.literal('protectBranch'),
      branch: z.string().min(1).max(200),
      approvals: z.number().int().min(0).max(6),
    })
    .strict(),
  z
    .object({
      kind: z.literal('mergeOptions'),
      squash: z.boolean(),
      merge: z.boolean(),
      rebase: z.boolean(),
      deleteBranchOnMerge: z.boolean(),
    })
    .strict()
    .refine((m) => m.squash || m.merge || m.rebase, 'Keep at least one way to merge.'),
  z.object({ kind: z.literal('labels'), labels: z.array(Label).min(1).max(20) }).strict(),
  z.object({ kind: z.literal('visibility'), private: z.boolean() }).strict(),
  z
    .object({
      kind: z.literal('collaborator'),
      login: z.string().regex(/^[A-Za-z0-9-]{1,39}$/),
      permission: z.enum(['pull', 'push', 'admin']),
    })
    .strict(),
]);

export const ApplyRepoChangeInput = z
  .object({ projectId: z.string().min(1), change: RepoChangeSchema })
  .strict();

export interface RepoProposal {
  id: string;
  title: string;
  /** Why, in a sentence. */
  why: string;
  change: RepoChange;
}

type Answers = z.output<typeof ProposeRepoSettingsInput>['answers'];

export interface RepoFacts {
  name: string;
  branch: string;
  /** The repo's visibility on the host now, when known. */
  private: boolean | null;
  description: string;
  /** Frameworks and tools the repo uses, as topics. */
  topics: string[];
}

const TOPIC_DEPS: Record<string, string> = {
  next: 'nextjs',
  react: 'react',
  vue: 'vue',
  nuxt: 'nuxt',
  svelte: 'svelte',
  '@sveltejs/kit': 'sveltekit',
  astro: 'astro',
  'solid-js': 'solidjs',
  hono: 'hono',
  expo: 'expo',
  'react-native': 'react-native',
  vite: 'vite',
  typescript: 'typescript',
  tailwindcss: 'tailwindcss',
};

/** What the repo's package.json says about it. */
export function factsOf(root: string, name: string, branch: string, isPrivate: boolean | null): RepoFacts {
  let pkg: { description?: unknown; dependencies?: object; devDependencies?: object } = {};
  try {
    pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as typeof pkg;
  } catch {
    // No package.json: no topics from it.
  }
  const deps = Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) });
  return {
    name,
    branch,
    private: isPrivate,
    description: typeof pkg.description === 'string' ? pkg.description.slice(0, 350) : '',
    topics: [...new Set(deps.flatMap((d) => (TOPIC_DEPS[d] ? [TOPIC_DEPS[d]] : [])))].slice(0, 10),
  };
}

const LABELS = [
  { name: 'bug', color: 'd73a4a', description: 'Something is broken' },
  { name: 'feature', color: '0e8a16', description: 'Something new' },
  { name: 'chore', color: 'c5def5', description: 'Housekeeping, no change in behavior' },
];

/** Proposals from your answers alone: what the AI starts from, and the fallback. */
export function ruleProposals(facts: RepoFacts, a: Answers): RepoProposal[] {
  const out: RepoProposal[] = [];
  const add = (title: string, why: string, change: RepoChange) =>
    out.push({ id: `p${out.length + 1}`, title, why, change });
  if (facts.description || facts.topics.length)
    add('Description and topics', 'So people find it and know what it is.', {
      kind: 'description',
      description: facts.description || facts.name,
      topics: facts.topics,
    });
  if (a.flow === 'pr')
    add(
      `Protect ${facts.branch}`,
      a.team === 'team'
        ? 'Changes land through pull requests with one approval, since a team works on it.'
        : 'Changes land through pull requests, so checks run before they merge.',
      { kind: 'protectBranch', branch: facts.branch, approvals: a.team === 'team' ? 1 : 0 },
    );
  add('Squash merges, delete merged branches', 'One commit per change keeps the history readable.', {
    kind: 'mergeOptions',
    squash: true,
    merge: false,
    rebase: false,
    deleteBranchOnMerge: true,
  });
  if (facts.private !== null && facts.private !== (a.visibility === 'private'))
    add(
      a.visibility === 'private' ? 'Make it private' : 'Make it public',
      a.visibility === 'private' ? 'Only people you add can see it.' : 'Anyone can see it.',
      { kind: 'visibility', private: a.visibility === 'private' },
    );
  if (a.team === 'team')
    add('Labels', 'A small set to sort issues and pull requests.', { kind: 'labels', labels: LABELS });
  for (const login of a.people)
    add(`Give ${login} push access`, 'You listed them as working on it.', {
      kind: 'collaborator',
      login,
      permission: 'push',
    });
  return out;
}

const SYSTEM = [
  'You set up a new code repository. You get facts about it, the owner’s answers, and a draft list of settings.',
  'Return the settings you recommend, as JSON that follows the schema. Keep only changes the answers support.',
  'Use only the kinds in the schema. Each item has a short title and one plain sentence saying why.',
  'Never invent people. Only give access to logins listed in the answers.',
].join(' ');

const SCHEMA = {
  type: 'object',
  properties: {
    proposals: {
      type: 'array',
      maxItems: 10,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          why: { type: 'string' },
          change: { type: 'object' },
        },
        required: ['title', 'why', 'change'],
      },
    },
  },
  required: ['proposals'],
};

const Answer = z.object({
  proposals: z
    .array(
      z.object({
        title: z.string().min(1).max(80),
        why: z.string().min(1).max(240),
        change: RepoChangeSchema,
      }),
    )
    .max(10),
});

/**
 * Asks the small model for the repo's settings. Its answer is checked: only known kinds, and
 * only people you named. When it can't answer, the rules' proposals stand.
 */
export async function proposeRepoSettings(
  facts: RepoFacts,
  answers: Answers,
  small: SmallModelProvider | undefined,
): Promise<{ proposals: RepoProposal[]; by: 'ai' | 'rules'; note: string | null }> {
  const draft = ruleProposals(facts, answers);
  if (!small)
    return { proposals: draft, by: 'rules', note: 'No AI is connected, so these come from your answers.' };
  try {
    const out = await small.complete({
      system: SYSTEM,
      prompt: JSON.stringify({ facts, answers, draft: draft.map(({ id: _id, ...p }) => p) }),
      schema: SCHEMA,
      maxTokens: 1200,
    });
    const parsed = Answer.parse(JSON.parse(out.text));
    const people = new Set(answers.people.map((p) => p.toLowerCase()));
    const proposals = parsed.proposals
      .filter((p) => p.change.kind !== 'collaborator' || people.has(p.change.login.toLowerCase()))
      .map((p, i) => ({ id: `p${i + 1}`, title: p.title, why: p.why, change: p.change as RepoChange }));
    if (!proposals.length) throw new StruktError('UNAVAILABLE', 'empty');
    return { proposals, by: 'ai', note: null };
  } catch {
    return {
      proposals: draft,
      by: 'rules',
      note: 'The AI couldn’t answer, so these come from your answers.',
    };
  }
}
