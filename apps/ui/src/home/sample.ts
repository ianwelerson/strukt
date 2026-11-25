/**
 * The mock's Home, for the plain-browser preview (no engine): the morning brief, a request to
 * start work, what Home found and the Ready to create card.
 */
import type { HomeAction, HomeMemory, HomeMessage, HomeOverview, HomeTimeline } from './types';

const today = new Date();
const at = (h: number, m: number) => new Date(today).setHours(h, m, 0, 0);

const chapter = {
  id: 'hch_2',
  seq: 2,
  title: 'Chapter 2',
  status: 'open' as const,
  turns: 4,
  day: '',
  startedAt: at(9, 0),
  endedAt: null,
};

const msg = (seq: number, kind: HomeMessage['kind'], text: string, time: number, data = {}): HomeMessage => ({
  seq,
  chapterId: chapter.id,
  kind,
  text,
  data,
  at: time,
});

const ready: HomeAction = {
  id: 'hac_ready',
  chapterId: chapter.id,
  kind: 'create_space',
  path: null,
  title: 'Pricing toggle',
  input: {
    projectId: 'web',
    title: 'Pricing toggle',
    stackedOn: 'yearly',
    brief: [
      '- Add a monthly / yearly toggle above the plan cards in `apps/web/app/routes/pricing.tsx`. Default: yearly.',
      "- Use `PriceTag`'s per-month price from the yearly price fix. Don't reimplement it.",
      '- Keep the period in the URL (`?period=`) so links share it.',
      "- Use `@harbor/ui`'s SegmentedControl, or follow the `new-component` skill.",
    ].join('\n'),
  },
  found: {
    project: { id: 'web', name: 'web', label: 'web (harbor/apps/web)', appPath: 'apps/web' },
    alternatives: [],
    ticket: null,
    ticketNote: "None found in Linear. I'll work without one. You can link or create one later.",
    related: [
      {
        spaceId: 'yearly',
        title: 'Yearly price shown as monthly',
        branch: 'hbr-12-yearly-price',
        reason: '"Yearly price shown as monthly" is changing PriceTag.tsx too.',
        files: ['apps/web/app/components/PriceTag.tsx'],
      },
    ],
    stackedOn: { spaceId: 'yearly', branch: 'hbr-12-yearly-price', title: 'Yearly price shown as monthly' },
    skills: ['new-component', 'review-interface', 'react-router-framework-mode'],
    workflow: 'ship-draft-pr',
    memoryFree: 52,
    memoryLevel: 'ok',
  },
  status: 'pending',
  result: null,
  error: null,
  createdAt: at(15, 42),
  decidedAt: null,
};

export const SAMPLE_TIMELINE: HomeTimeline = {
  on: true,
  chapter,
  chapters: [
    {
      id: 'hch_1',
      seq: 1,
      title: 'Chapter 1',
      status: 'closed',
      turns: 27,
      day: '',
      startedAt: at(9, 0) - 86_400_000,
      endedAt: at(18, 0) - 86_400_000,
    },
    chapter,
  ],
  messages: [
    msg(
      1,
      'brief',
      'Since you last looked: "Touch drag between columns" is done and waiting for your review; one card waits on you in "Rate-limit the waitlist endpoint". Memory got tight once at 15:11, and a heavy process was paused.',
      at(9, 0),
      { spaceIds: ['waitlist', 'touch'] },
    ),
    msg(
      2,
      'user',
      'Start working on harbor web: add a monthly / yearly toggle to the pricing page. Default to yearly.',
      at(15, 42),
    ),
    msg(3, 'assistant', "Here's what I found before starting.", at(15, 42)),
    msg(4, 'action', 'Ready to create "Pricing toggle"', at(15, 42), { actionId: ready.id }),
  ],
  actions: [ready],
  spaces: [],
  running: false,
  streaming: '',
  context: { used: 68_000, window: 200_000, percent: 34 },
  suggestChapter: false,
};

export const SAMPLE_MEMORY: HomeMemory[] = [
  ['you', 'Most work happens without a ticket. Only look one up when I mention it.'],
  ['you', 'Prefer basing new work on related branches over waiting for merges.'],
  ['projects', 'harbor: pnpm + turbo. Run checks per app with `--filter`.'],
  ['projects', 'harbor: shared UI in `@harbor/ui`, money in `@harbor/core`.'],
  ['rules', "Don't start new spaces after 19:00 unless I ask."],
].map(([group, text], i) => ({
  id: `hmm_${i}`,
  group: group as HomeMemory['group'],
  text: text!,
  projectId: null,
  source: 'you',
  createdAt: 0,
  updatedAt: 0,
}));

export const SAMPLE_OVERVIEW: HomeOverview = {
  needsYou: {
    inbox: [
      {
        cardId: 'card_1',
        kind: 'question',
        title: 'Where should rate-limit counters live?',
        spaceId: 'waitlist',
        space: 'Rate-limit the waitlist endpoint',
      },
      {
        cardId: 'card_2',
        kind: 'confirm',
        title: "Ship with checks was removed from web's repo",
        spaceId: null,
        space: null,
        about: 'workflow_removed',
        projectId: 'web',
      },
    ],
    // The same three PRs Code Review waits on.
    reviews: [
      {
        codeReviewId: 'r91',
        repo: 'harbor/harbor',
        number: 91,
        title: 'Waitlist CSV export endpoint',
        author: 'lena-m',
      },
      {
        codeReviewId: 'r93',
        repo: 'harbor/harbor',
        number: 93,
        title: 'Column WIP limits',
        author: 'tomasz-k',
      },
      {
        codeReviewId: 'r90',
        repo: 'harbor/harbor',
        number: 90,
        title: 'Bump turbo to 2.12',
        author: 'renovate[bot]',
      },
    ],
    work: [],
    home: [],
  },
  spaces: [],
  queuedItems: [],
  vitals: { memory: { freePct: 52, level: 'ok' }, slots: { used: 2, capacity: 4, mode: 'auto' } },
  brief: {
    text: 'Since you last looked: PR #49 got Maya’s approval overnight. Rate-limit asked two questions at 8:52. Memory stayed fine, nothing was paused.',
    at: sampleToday(9.08),
  },
  today: {
    from: sampleToday(0),
    to: sampleToday(14.5),
    spaces: [
      { spaceId: 'waitlist', stretches: [run(9.5, 11), pause(11, 11.3), run(11.3, 13.4), ask(13.4, 14.5)] },
      { spaceId: 'limits', stretches: [run(9, 12.2), ask(12.6, 14.5)] },
      { spaceId: 'yearly', stretches: [ask(9, 9.9), run(9.9, 14.5)] },
      { spaceId: 'touch', stretches: [run(9, 10.5), rev(10.5, 14.5)] },
      { spaceId: 'filters', stretches: [run(9, 9.6), rev(9.6, 14.5)] },
      { spaceId: 'governor', stretches: [run(11.5, 12.7), pause(12.7, 14.5)] },
    ],
  },
};

/** A time today in the preview, by the hour (14.5 is 14:30). */
function sampleToday(hour: number): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime() + hour * 3_600_000;
}
function run(from: number, to: number) {
  return { kind: 'run' as const, from: sampleToday(from), to: sampleToday(to) };
}
function ask(from: number, to: number) {
  return { kind: 'ask' as const, from: sampleToday(from), to: sampleToday(to) };
}
function rev(from: number, to: number) {
  return { kind: 'rev' as const, from: sampleToday(from), to: sampleToday(to) };
}
function pause(from: number, to: number) {
  return { kind: 'pause' as const, from: sampleToday(from), to: sampleToday(to) };
}

/** Reads for the preview: the same shapes the engine answers with. */
/** What the preview's chat runs on, so its provider, model and effort menu shows. */
const SAMPLE_CHOICE = {
  providers: [{ id: 'claude', label: 'Claude' }],
  provider: 'claude',
  model: 'claude-opus-5-5',
  effort: 'medium',
  effortSupported: true,
  models: [
    {
      id: 'claude-opus-5-5',
      label: 'Opus 5.5',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'medium',
      default: true,
    },
    {
      id: 'claude-sonnet-5-5',
      label: 'Sonnet 5.5',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'medium',
    },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5', efforts: ['low', 'medium', 'high'], defaultEffort: 'low' },
  ],
};

export function sampleHomeRead(path: string): unknown {
  if (path === 'home.timeline') return SAMPLE_TIMELINE;
  if (path === 'home.memory') return SAMPLE_MEMORY;
  if (path === 'home.overview') return SAMPLE_OVERVIEW;
  if (path === 'home.models') return SAMPLE_CHOICE;
  if (path === 'settings.get')
    return { 'home.dailyChapter': true, 'home.suggestChapter': true, 'home.autoChapter': false };
  return null;
}
