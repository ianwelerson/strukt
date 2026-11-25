/**
 * Each sample space's own work for the plain-browser preview: its conversation, the files it
 * changed, its AI usage today and its timeline. The numbers match the one sample sheet (the
 * Activity sample and Spaces today on Home), so a space's Overview agrees with its conversation.
 * All names are made up.
 */
import type { Entry } from './types';

/** One step of the open chapter: kind, text and the entry's data. */
export type ScriptEntry = [Entry['kind'], string, Record<string, unknown>?];

export interface ScriptChange {
  path: string;
  added: number;
  deleted: number;
  byAi: boolean;
  status?: 'modified' | 'added';
  /** The file's diff, as the Changes view shows it. */
  diff: string;
}

export interface SpaceScript {
  /** The closed chapters before the open one, oldest first. */
  closed: { title: string; summary: string }[];
  open: { title: string; handover?: string };
  entries: ScriptEntry[];
  /** How full the context is, in percent. */
  context: number;
  /** The chip above the composer once the turn ends. */
  suggestion: string | null;
  changes: ScriptChange[];
  /** The paths the last turn changed. */
  thisTurn: string[];
  /** The live hunk the editor and Changes offer to keep or revert. */
  hunk: { path: string; line: number; removed: string } | null;
  /** What a simulated turn searches for. */
  search: string;
  /** AI turns today: model, tokens in and out, cost and the hour (14.5 is 14:30). */
  usage: { model: string; input: number; output: number; costUsd: number; hour: number }[];
  /** The space's timeline, newest first. */
  moments: { text: string; tone: 'ok' | 'warn' | 'bad' | 'info'; hour: number }[];
}

const diff = (path: string, at: string, lines: string[]) =>
  [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, at, ...lines, ''].join('\n');

const fresh = (path: string, lines: string[]) =>
  diff(
    path,
    `@@ -0,0 +1,${lines.length} @@`,
    lines.map((l) => `+${l}`),
  );

const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';

const read = (id: string, file: string, parentId?: string): ScriptEntry => [
  'tool_use',
  `Read ${file}`,
  { id, name: 'Read', file, ...(parentId ? { parentId } : {}) },
];
const run = (id: string, command: string): ScriptEntry => [
  'tool_use',
  `Run ${command}`,
  { id, name: 'Bash' },
];

const SCRIPTS: Record<string, SpaceScript> = {
  yearly: {
    closed: [
      {
        title: 'Find the price bug',
        summary:
          '- The yearly price was divided by 12 twice\n- Fix lives in PriceTag\n- Rounding on odd prices still open',
      },
    ],
    open: {
      title: 'Review fixes and preview',
      handover:
        '- The yearly price was divided by 12 twice\n- Fix lives in PriceTag\n- Rounding on odd prices still open',
    },
    entries: [
      ['user', 'Show the per-month price on the yearly plan, with "billed yearly" below.'],
      [
        'reasoning',
        'The yearly card renders PriceTag with the yearly total. Divide once for the per-month line and keep the total below it.',
      ],
      read('s1', 'app/routes/pricing.tsx'),
      ['tool_use', 'Explore: where yearlyPrice is used', { id: 's2', name: 'Task' }],
      ['tool_use', 'Search for yearlyPrice', { id: 's3', name: 'Grep', parentId: 's2' }],
      read('s4', 'app/components/PriceTag.tsx', 's2'),
      [
        'tool_use',
        'Edit app/routes/pricing.tsx',
        {
          id: 's5',
          name: 'Edit',
          file: 'app/routes/pricing.tsx',
          writes: true,
          diff: {
            file: 'app/routes/pricing.tsx',
            hunks: [
              {
                old: '  <PriceTag amount={plan.yearly} />\n',
                new: '  <PriceTag amount={plan.yearly / 12} />\n  <small>billed yearly</small>\n',
              },
            ],
            added: 2,
            removed: 1,
          },
        },
      ],
      run('s6', 'pnpm test --filter web'),
      [
        'assistant',
        'It now shows the per-month equivalent, and I added 4 cases to `pricing.test.tsx`. All tests pass.',
      ],
    ],
    context: 18,
    suggestion: 'Add a test for odd prices',
    changes: [
      {
        path: 'app/routes/pricing.tsx',
        added: 2,
        deleted: 1,
        byAi: true,
        diff: diff(
          'app/routes/pricing.tsx',
          '@@ -12,7 +12,8 @@ export function PriceTag({ plan, period }: Props) {',
          [
            '   const price =',
            "     period === 'yearly'",
            '-      ? Math.round(plan.yearlyPrice / 12 / 12)',
            '+      ? Math.round(plan.yearlyPrice / 12)',
            '       : plan.monthlyPrice;',
            '   return (',
            '     <span className="price">',
            "+      {period === 'yearly' ? <small>billed yearly</small> : null}",
          ],
        ),
      },
      {
        path: 'app/routes/pricing.test.tsx',
        added: 38,
        deleted: 0,
        byAi: true,
        diff: diff('app/routes/pricing.test.tsx', '@@ -40,0 +41,4 @@', [
          "+it('shows the yearly plan per month', () => {",
          '+  render(<PriceTag plan={pro} period="yearly" />);',
          "+  expect(screen.getByText('$16')).toBeTruthy();",
          '+});',
        ]),
      },
      {
        path: 'packages/core/src/money.ts',
        added: 14,
        deleted: 0,
        byAi: false,
        diff: diff('packages/core/src/money.ts', '@@ -20,0 +21,3 @@', [
          '+export function perMonth(yearly: number): number {',
          '+  return Math.round(yearly / 12);',
          '+}',
        ]),
      },
    ],
    thisTurn: ['app/routes/pricing.tsx'],
    hunk: {
      path: 'app/routes/pricing.tsx',
      line: 14,
      removed: '      ? Math.round(plan.yearlyPrice / 12 / 12)\n',
    },
    search: 'PriceTag',
    usage: [
      { model: OPUS, input: 0.9e6, output: 0.2e6, costUsd: 1.6, hour: 10 },
      { model: HAIKU, input: 0.25e6, output: 0.05e6, costUsd: 0.5, hour: 13 },
    ],
    moments: [
      { text: '4 tests added, all passing', tone: 'ok', hour: 13.8 },
      { text: 'Chapter 2 started from a handover', tone: 'info', hour: 9.9 },
      { text: 'Asked whether to round odd prices', tone: 'warn', hour: 9 },
    ],
  },

  waitlist: {
    closed: [],
    open: { title: 'Add the rate limiter' },
    entries: [
      ['user', 'Rate-limit POST /waitlist to 5 requests a minute per IP. Return 429 with Retry-After.'],
      [
        'reasoning',
        'The route has no middleware yet. A small limiter in front of it works, but the counters have to be shared once the API runs on more than one instance.',
      ],
      read('s1', 'apps/api/src/routes/waitlist.ts'),
      ['tool_use', 'Search for rateLimit', { id: 's2', name: 'Grep' }],
      [
        'tool_use',
        'Edit apps/api/src/routes/waitlist.ts',
        {
          id: 's3',
          name: 'Edit',
          file: 'apps/api/src/routes/waitlist.ts',
          writes: true,
          diff: {
            file: 'apps/api/src/routes/waitlist.ts',
            hunks: [
              {
                old: "router.post('/waitlist', join);\n",
                new: "router.post('/waitlist', rateLimit({ perMinute: 5 }), join);\n",
              },
            ],
            added: 1,
            removed: 1,
          },
        },
      ],
      run('s4', 'pnpm test --filter api'),
      [
        'assistant',
        'The limiter returns 429 with Retry-After after 5 requests a minute, with 3 new tests. All 44 tests pass. It counts in memory for now. Where should the counters live? I asked above.',
      ],
    ],
    context: 76,
    suggestion: 'Use the existing Redis',
    changes: [
      {
        path: 'apps/api/src/middleware/rate-limit.ts',
        added: 41,
        deleted: 0,
        byAi: true,
        status: 'added',
        diff: fresh('apps/api/src/middleware/rate-limit.ts', [
          'export function rateLimit({ perMinute }: { perMinute: number }) {',
          '  const hits = new Map<string, number[]>();',
          '  return (req: Request, res: Response, next: Next) => {',
          '    const now = Date.now();',
          '    const recent = (hits.get(req.ip) ?? []).filter((t) => now - t < 60_000);',
          '    if (recent.length >= perMinute) return res.status(429).set("Retry-After", "60").end();',
          '    hits.set(req.ip, [...recent, now]);',
          '    next();',
          '  };',
          '}',
        ]),
      },
      {
        path: 'apps/api/src/routes/waitlist.ts',
        added: 2,
        deleted: 1,
        byAi: true,
        diff: diff('apps/api/src/routes/waitlist.ts', '@@ -1,6 +1,7 @@', [
          " import { Router } from 'express';",
          "+import { rateLimit } from '../middleware/rate-limit';",
          " import { join } from '../waitlist/join';",
          ' ',
          "-router.post('/waitlist', join);",
          "+router.post('/waitlist', rateLimit({ perMinute: 5 }), join);",
        ]),
      },
      {
        path: 'apps/api/test/waitlist.test.ts',
        added: 28,
        deleted: 0,
        byAi: true,
        diff: diff('apps/api/test/waitlist.test.ts', '@@ -30,0 +31,4 @@', [
          "+it('answers 429 after 5 requests a minute', async () => {",
          '+  for (let i = 0; i < 5; i++) await join(app);',
          '+  expect((await join(app)).status).toBe(429);',
          '+});',
        ]),
      },
    ],
    thisTurn: ['apps/api/src/routes/waitlist.ts', 'apps/api/src/middleware/rate-limit.ts'],
    hunk: { path: 'apps/api/src/routes/waitlist.ts', line: 5, removed: "router.post('/waitlist', join);\n" },
    search: 'rateLimit',
    usage: [
      { model: OPUS, input: 1.3e6, output: 0.2e6, costUsd: 2.2, hour: 10 },
      { model: OPUS, input: 1.1e6, output: 0.2e6, costUsd: 1.92, hour: 12.5 },
    ],
    moments: [
      { text: 'Asked where the counters should live', tone: 'warn', hour: 13.4 },
      { text: '44 tests passed at a1f9c02', tone: 'ok', hour: 13.3 },
      { text: 'Paused for memory, then resumed', tone: 'info', hour: 11 },
      { text: 'Chapter 1 started', tone: 'info', hour: 9.5 },
    ],
  },

  limits: {
    closed: [],
    open: { title: 'Show plan limits' },
    entries: [
      ['user', 'List each plan’s seat and project limits on its pricing card.'],
      read('s1', 'app/routes/pricing.tsx'),
      read('s2', 'packages/core/src/plans.ts'),
      [
        'tool_use',
        'Write app/components/PlanLimits.tsx',
        { id: 's3', name: 'Write', file: 'app/components/PlanLimits.tsx', writes: true },
      ],
      run('s4', 'pnpm test --filter web'),
      [
        'assistant',
        'Each plan card now lists its seats and projects, read from `plans.ts` so they stay in step. 5 commits on the branch, and the tests pass. It’s ready for a PR when you are.',
      ],
    ],
    context: 31,
    suggestion: 'Open a draft PR',
    changes: [
      {
        path: 'app/components/PlanLimits.tsx',
        added: 36,
        deleted: 0,
        byAi: true,
        status: 'added',
        diff: fresh('app/components/PlanLimits.tsx', [
          'export function PlanLimits({ plan }: { plan: Plan }) {',
          '  return (',
          '    <ul className="limits">',
          '      <li>{plan.seats} seats</li>',
          '      <li>{plan.projects} projects</li>',
          '    </ul>',
          '  );',
          '}',
        ]),
      },
      {
        path: 'app/routes/pricing.tsx',
        added: 1,
        deleted: 0,
        byAi: true,
        diff: diff('app/routes/pricing.tsx', '@@ -30,3 +30,4 @@', [
          '       <PriceTag plan={plan} period={period} />',
          '+      <PlanLimits plan={plan} />',
          '     </article>',
        ]),
      },
      {
        path: 'app/components/PlanLimits.test.tsx',
        added: 22,
        deleted: 0,
        byAi: true,
        status: 'added',
        diff: fresh('app/components/PlanLimits.test.tsx', [
          "it('lists seats and projects', () => {",
          '  render(<PlanLimits plan={team} />);',
          "  expect(screen.getByText('10 seats')).toBeTruthy();",
          '});',
        ]),
      },
    ],
    thisTurn: ['app/components/PlanLimits.tsx', 'app/routes/pricing.tsx'],
    hunk: null,
    search: 'seats',
    usage: [
      { model: OPUS, input: 1.2e6, output: 0.2e6, costUsd: 2.1, hour: 10 },
      { model: OPUS, input: 0.7e6, output: 0.1e6, costUsd: 1.3, hour: 12 },
    ],
    moments: [
      { text: 'Turn ended, ready for a PR', tone: 'warn', hour: 12.6 },
      { text: 'Tests passed at 7c41e2b', tone: 'ok', hour: 12.2 },
      { text: 'Chapter 1 started', tone: 'info', hour: 9 },
    ],
  },

  touch: {
    closed: [],
    open: { title: 'Touch drag' },
    entries: [
      ['user', 'Cards should drag between columns on a phone too.'],
      read('s1', 'apps/board/src/board/useDrag.ts'),
      [
        'tool_use',
        'Edit apps/board/src/board/useDrag.ts',
        { id: 's2', name: 'Edit', file: 'apps/board/src/board/useDrag.ts', writes: true },
      ],
      run('s3', 'pnpm test --filter board'),
      [
        'assistant',
        'Drag now listens to pointer events, so touch works the same as a mouse. I opened draft PR #48. CI is running.',
      ],
    ],
    context: 22,
    suggestion: 'Check the CI run on #48',
    changes: [
      {
        path: 'apps/board/src/board/useDrag.ts',
        added: 12,
        deleted: 9,
        byAi: true,
        diff: diff('apps/board/src/board/useDrag.ts', '@@ -8,4 +8,4 @@', [
          "-  el.addEventListener('mousedown', start);",
          "+  el.addEventListener('pointerdown', start);",
          "-  window.addEventListener('mousemove', move);",
          "+  window.addEventListener('pointermove', move);",
        ]),
      },
      {
        path: 'apps/board/src/board/Column.tsx',
        added: 1,
        deleted: 0,
        byAi: true,
        diff: diff('apps/board/src/board/Column.tsx', '@@ -15,2 +15,3 @@', [
          '     <section className="column"',
          "+      style={{ touchAction: 'none' }}",
          '     >',
        ]),
      },
    ],
    thisTurn: ['apps/board/src/board/useDrag.ts'],
    hunk: null,
    search: 'mousedown',
    usage: [{ model: OPUS, input: 0.35e6, output: 0.05e6, costUsd: 0.6, hour: 9.5 }],
    moments: [
      { text: 'Draft PR #48 opened, CI running', tone: 'info', hour: 10.5 },
      { text: 'Chapter 1 started', tone: 'info', hour: 9 },
    ],
  },

  filters: {
    closed: [],
    open: { title: 'Filters in the URL' },
    entries: [
      ['user', 'Keep the board’s filters in the URL so a shared link opens the same view.'],
      read('s1', 'apps/board/src/board/Filters.tsx'),
      run('s2', 'pnpm test --filter board'),
      ['assistant', 'Filters now live in `?filter=`, and the back button restores them. PR #49 is open.'],
    ],
    context: 27,
    suggestion: null,
    changes: [
      {
        path: 'apps/board/src/board/Filters.tsx',
        added: 18,
        deleted: 6,
        byAi: true,
        diff: diff('apps/board/src/board/Filters.tsx', '@@ -3,2 +3,2 @@', [
          '-  const [filter, setFilter] = useState(initial);',
          "+  const [filter, setFilter] = useSearchParam('filter', initial);",
        ]),
      },
    ],
    thisTurn: [],
    hunk: null,
    search: 'useSearchParam',
    // Its work was yesterday: nothing today.
    usage: [],
    moments: [
      { text: 'Maya approved PR #49', tone: 'ok', hour: 8.5 },
      { text: 'Checks passed on #49', tone: 'ok', hour: 9.6 },
    ],
  },

  governor: {
    closed: [],
    open: { title: 'Prototype' },
    entries: [
      ['user', 'Sketch a governor that pauses the heaviest process when free memory drops under 10%.'],
      read('s1', 'packages/governor/src/index.ts'),
      [
        'tool_use',
        'Write packages/governor/src/pressure.ts',
        { id: 's2', name: 'Write', file: 'packages/governor/src/pressure.ts', writes: true },
      ],
      [
        'assistant',
        'The first pass reads memory pressure every 2 s and picks the heaviest process to pause. Strukt paused this space for memory before the tests ran.',
      ],
    ],
    context: 12,
    suggestion: null,
    changes: [
      {
        path: 'packages/governor/src/pressure.ts',
        added: 48,
        deleted: 0,
        byAi: true,
        status: 'added',
        diff: fresh('packages/governor/src/pressure.ts', [
          'export function heaviest(groups: Group[]): Group | undefined {',
          '  return [...groups].sort((a, b) => b.bytes - a.bytes)[0];',
          '}',
        ]),
      },
    ],
    thisTurn: ['packages/governor/src/pressure.ts'],
    hunk: null,
    search: 'pressure',
    usage: [{ model: SONNET, input: 0.42e6, output: 0.08e6, costUsd: 0.7, hour: 12 }],
    moments: [
      { text: 'Paused for memory', tone: 'warn', hour: 12.7 },
      { text: 'Chapter 1 started', tone: 'info', hour: 11.5 },
    ],
  },

  skills: {
    closed: [],
    open: { title: 'Skills page' },
    entries: [
      ['user', 'Write the user guide page for Skills: what one is, where they live and how to add one.'],
      read('s1', 'docs/user/skills.md'),
      [
        'tool_use',
        'Edit docs/user/skills.md',
        { id: 's2', name: 'Edit', file: 'docs/user/skills.md', writes: true },
      ],
      ['assistant', 'The page has its three sections. I’m checking each link against the app next.'],
    ],
    context: 9,
    suggestion: null,
    changes: [
      {
        path: 'docs/user/skills.md',
        added: 64,
        deleted: 3,
        byAi: true,
        diff: diff('docs/user/skills.md', '@@ -1,3 +1,6 @@', [
          '-# Skills (draft)',
          '+# Skills',
          '+',
          '+A skill is a set of instructions an agent loads when a task needs it.',
        ]),
      },
    ],
    thisTurn: ['docs/user/skills.md'],
    hunk: null,
    search: 'skills',
    usage: [{ model: SONNET, input: 0.5e6, output: 0.1e6, costUsd: 0.9, hour: 11 }],
    moments: [{ text: 'Chapter 1 started', tone: 'info', hour: 10.5 }],
  },
};

/** A space with no work in the sample yet (setting up, failed setup, or one made in the preview). */
const EMPTY: SpaceScript = {
  closed: [],
  open: { title: 'Chapter 1' },
  entries: [],
  context: 0,
  suggestion: null,
  changes: [],
  thisTurn: [],
  hunk: null,
  search: 'TODO',
  usage: [],
  moments: [],
};

/** The sample script of a space, by id. */
export const scriptOf = (spaceId: string): SpaceScript => SCRIPTS[spaceId] ?? EMPTY;

/** A time today in the preview, by the hour (14.5 is 14:30), as Spaces today draws it. */
export function sampleHour(hour: number): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime() + hour * 3_600_000;
}
