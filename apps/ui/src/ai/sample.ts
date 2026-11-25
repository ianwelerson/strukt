/**
 * A stand-in for the engine's AI procedures in a plain browser (no desktop app). It answers
 * from made-up data and simulates turns, so the AI screens can be looked at and clicked
 * through without the daemon. It never calls an AI service.
 */
import type { BridgeQuery, BridgeWrite } from '@strukt/shared/browser';
import { SPACES } from '../data/sample';
import { sampleHour, scriptOf, type SpaceScript } from './sampleSpaces';
import type {
  AskTabData,
  Changes,
  ChapterInfo,
  Entry,
  InboxCardData,
  Live,
  ModelOption,
  SlashCommandInfo,
  Timeline,
} from './types';

const SAMPLE_COMMANDS: SlashCommandInfo[] = [
  {
    name: 'outline',
    description: 'Outline the approach before touching code',
    source: 'strukt',
    hint: '<goal>',
  },
  {
    name: 'add-tests',
    description: 'Add tests for the change and run them',
    source: 'strukt',
    hint: '<what>',
  },
  { name: 'look-over', description: 'Look over the branch and list problems', source: 'strukt' },
  { name: 'walkthrough', description: 'Walk a reviewer through the change', source: 'strukt' },
  { name: 'save-work', description: 'Save the work as small commits', source: 'strukt' },
];

interface SampleSpace {
  id: string;
  chapters: ChapterInfo[];
  entries: Entry[];
  live: Live;
  mode: 'editor' | 'ai';
}

const MODELS: ModelOption[] = [
  {
    id: 'claude-opus-5-5',
    label: 'Opus 5.5',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
    contextWindow: 1_000_000,
    default: true,
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Sonnet 5.5',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
    contextWindow: 1_000_000,
  },
  {
    id: 'claude-haiku-5-5',
    label: 'Haiku 5.5',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'medium',
    contextWindow: 1_000_000,
  },
];

let seq = 0;
const at = Date.now() - 20 * 60_000;

function chapter(
  n: number,
  title: string,
  status: ChapterInfo['status'],
  extra: Partial<ChapterInfo> = {},
): ChapterInfo {
  return {
    id: `sample-ch-${n}-${title}`,
    seq: n,
    title,
    status,
    turns: 4,
    costUsd: 0.42,
    contextUsed: 0,
    contextWindow: 1_000_000,
    handover: null,
    summary: null,
    startedAt: at,
    endedAt: status === 'closed' ? at + 10 * 60_000 : null,
    canAsk: true,
    ...extra,
  };
}

const entry = (
  chapterId: string,
  kind: Entry['kind'],
  text: string,
  data: Record<string, unknown> = {},
  turnId = 'sample-turn',
): Entry => ({
  seq: ++seq,
  chapterId,
  turnId,
  kind,
  text,
  data,
  at: at + seq * 30_000,
});

const idle = (percent: number): Live => ({
  status: 'idle',
  turnId: null,
  startedAt: null,
  partial: '',
  activity: null,
  steps: 0,
  waiting: [],
  provider: 'claude',
  model: 'claude-opus-5-5',
  effort: 'high',
  context: { used: percent * 10_000, window: 1_000_000, percent },
  suggestNewChapter: percent >= 70,
  compactPending: false,
  sessionOpen: true,
  takenOver: false,
  suggestion: null,
  capabilities: { sendNow: true, compact: true, fork: true, effort: true, takeOver: true, rollback: true },
});

function seed(id: string): SampleSpace {
  const script = scriptOf(id);
  const closed = script.closed.map((c, i) => chapter(i + 1, c.title, 'closed', { summary: c.summary }));
  const open = chapter(closed.length + 1, script.open.title, 'open', {
    handover: script.open.handover ?? null,
    turns: script.entries.filter((e) => e[0] === 'user').length,
  });
  const entries = [
    ...(script.open.handover
      ? [
          entry(open.id, 'system', `Chapter ${open.seq} started from a handover.`, {
            handover: script.open.handover,
          }),
        ]
      : []),
    ...script.entries.map(([kind, text, data]) => entry(open.id, kind, text, data)),
  ];
  const live = { ...idle(script.context), suggestion: script.suggestion };
  return { id, chapters: [...closed, open], entries, live, mode: 'editor' };
}

/** The sample's handover draft: where the open chapter got to and what comes next. */
function handoverOf(spaceId: string): string {
  const script = scriptOf(spaceId);
  const said = [...script.entries].reverse().find((e) => e[0] === 'assistant')?.[1];
  return [
    said ? `- ${said.split('. ')[0]!.replace(/\.$/, '')}` : `- ${script.open.title}`,
    ...(script.suggestion ? [`- Next: ${script.suggestion}`] : []),
  ].join('\n');
}

/** The first file a space changed, for the sample's rollbacks. */
const firstFile = (spaceId: string) => scriptOf(spaceId).changes[0]?.path ?? 'README.md';

/** A space's changed files, as the engine's ai.changes answers. */
function changesOf(spaceId: string): Changes {
  const script = scriptOf(spaceId);
  const row = (c: SpaceScript['changes'][number]) => ({
    path: c.path,
    added: c.added,
    deleted: c.deleted,
    status: c.status ?? ('modified' as const),
    byAi: c.byAi,
  });
  return {
    available: true,
    turnId: 'sample-turn',
    all: script.changes.map(row),
    thisTurn: script.changes.filter((c) => script.thisTurn.includes(c.path)).map(row),
  };
}

/** One sample engine per page, keyed by space id. */
export function createSampleBridge() {
  const spaces = new Map<string, SampleSpace>();
  const asks = new Map<string, unknown[]>();
  const tabs = new Map<string, AskTabData[]>();
  // Spaces whose sample AI hunk you kept or reverted.
  const kept = new Set<string>();
  const get = (id: string) => {
    let s = spaces.get(id);
    if (!s) spaces.set(id, (s = seed(id)));
    return s;
  };

  /** What a sample turn does, one step at a time, so the working row has steps to show. */
  const stepsOf = (
    spaceId: string,
  ): { kind: Entry['kind']; text: string; data: Record<string, unknown> }[] => {
    const { search } = scriptOf(spaceId);
    const project = SPACES.find((x) => x.id === spaceId)?.projectId ?? 'web';
    return [
      {
        kind: 'reasoning',
        text: 'Start from what this space already changed, then run its tests.',
        data: {},
      },
      { kind: 'tool_use', text: 'Read README.md', data: { id: 's1', name: 'Read', file: 'README.md' } },
      {
        kind: 'tool_result',
        text: '# harbor\nThe web app, the API and the board.\n',
        data: { toolUseId: 's1', ok: true },
      },
      { kind: 'tool_use', text: `Search "${search}"`, data: { id: 's2', name: 'Grep' } },
      {
        kind: 'tool_result',
        text: `${
          scriptOf(spaceId)
            .changes.map((c) => c.path)
            .join('\n') || 'No matches'
        }\n`,
        data: { toolUseId: 's2', ok: true },
      },
      { kind: 'tool_use', text: `Run pnpm test --filter ${project}`, data: { id: 's3', name: 'Bash' } },
      {
        kind: 'tool_result',
        text: 'Tests  42 passed (42)\nDuration  3.1s',
        data: { toolUseId: 's3', ok: true },
      },
    ];
  };

  function step(s: SampleSpace, turn: string, i: number, text: string) {
    if (s.live.status !== 'working' || s.live.turnId !== turn) return;
    const next = stepsOf(s.id)[i];
    if (!next) return finishTurn(s, text);
    const open = s.chapters.find((c) => c.status === 'open')!;
    s.entries.push(entry(open.id, next.kind, next.text, next.data, turn));
    if (next.kind === 'tool_use') s.live = { ...s.live, activity: next.text, steps: s.live.steps + 1 };
    setTimeout(() => step(s, turn, i + 1, text), 1800);
  }

  function finishTurn(s: SampleSpace, text: string) {
    const open = s.chapters.find((c) => c.status === 'open')!;
    const turn = s.live.turnId ?? 'sample-turn';
    s.entries.push(
      entry(
        open.id,
        'assistant',
        `This is sample data, so nothing ran. In the app, Claude would now work on: ${text}`,
        {},
        turn,
      ),
    );
    const next = s.live.waiting.shift();
    s.live = {
      ...s.live,
      status: 'idle',
      turnId: null,
      startedAt: null,
      activity: null,
      partial: '',
      suggestion: 'Run the tests',
    };
    if (next) startTurn(s, next.text);
  }

  function startTurn(s: SampleSpace, text: string) {
    const open = s.chapters.find((c) => c.status === 'open')!;
    const turn = `t${seq + 1}`;
    s.entries.push(entry(open.id, 'user', text, {}, turn));
    s.live = {
      ...s.live,
      suggestion: null,
      status: 'working',
      turnId: turn,
      startedAt: Date.now(),
      activity: 'Thinking',
      steps: 0,
    };
    setTimeout(() => step(s, turn, 0, text), 600);
  }

  // Inbox cards for the sample: a question with a recommendation and a command to approve.
  const cards = new Map<string, InboxCardData[]>();
  const cardsOf = (spaceId: string): InboxCardData[] => {
    // Only a space that waits on you asks: a working space shows no cards (one sample sheet).
    const known = SPACES.find((x) => x.id === spaceId);
    if (known && known.status !== 'needs') return [];
    if (!cards.has(spaceId)) {
      // Right after the conversation so far, so a message you send later sits below the cards.
      const at = (get(spaceId).entries.at(-1)?.at ?? Date.now()) + 1;
      const base = {
        spaceId,
        body: '',
        detail: null,
        ref: null,
        state: 'open' as const,
        answer: null,
        autoDecided: false,
      };
      cards.set(spaceId, [
        {
          ...base,
          id: `card-q-${spaceId}`,
          kind: 'question',
          title: 'Where should rate-limit counters live?',
          options: [
            {
              label: 'Existing Redis in the services package',
              description: 'Recommended. Already deployed, works across instances.',
            },
            { label: 'Postgres table', description: 'No new dependency, but more writes on a hot path.' },
          ],
          recommended: 0,
          blocking: false,
          createdAt: at,
        },
        {
          ...base,
          id: `card-a-${spaceId}`,
          kind: 'approval',
          title: 'Run this command?',
          body: 'pnpm isn’t on the list of programs that run without asking.',
          detail: 'pnpm install --frozen-lockfile',
          alwaysAllow: 'pnpm install',
          options: [],
          recommended: null,
          blocking: true,
          createdAt: at + 1,
        },
      ]);
    }
    return cards.get(spaceId)!;
  };

  return {
    async query<T>(path: BridgeQuery, input?: unknown): Promise<T> {
      const i = (input ?? {}) as { spaceId?: string; afterSeq?: number; chapterId?: string };
      if (path === 'ai.models') return { provider: 'claude', models: MODELS } as T;
      if (path === 'ai.routes')
        return {
          provider: 'claude',
          auto: true,
          routes: [
            {
              workload: 'space',
              label: 'Spaces',
              why: '',
              model: 'claude-opus-5-5',
              modelLabel: 'Opus 5.5',
              effort: 'medium',
            },
            {
              workload: 'chat',
              label: 'Home and project chats',
              why: '',
              model: 'claude-sonnet-5-5',
              modelLabel: 'Sonnet 5.5',
              effort: 'medium',
            },
            {
              workload: 'subagent',
              label: 'Sub-agents that search and read',
              why: '',
              model: 'claude-haiku-5-5',
              modelLabel: 'Haiku 5.5',
              effort: 'medium',
            },
          ],
        } as T;
      if (path === 'ai.changes') return changesOf(i.spaceId!) as T;
      if (path === 'ai.diff') {
        const file = (input as { path: string }).path;
        const change = scriptOf(i.spaceId!).changes.find((c) => c.path === file);
        return { path: file, diff: change?.diff ?? '' } as T;
      }
      if (path === 'ai.hunks') {
        const hunk = scriptOf(i.spaceId!).hunk;
        const asked = (input as { path?: string }).path;
        const shown = hunk && !kept.has(i.spaceId!) && (!asked || asked === hunk.path);
        return {
          available: true,
          turn: { id: 'trn_sample', seq: 4, running: false },
          agent: 'Claude',
          files: shown
            ? [
                {
                  path: hunk.path,
                  hunks: [
                    {
                      id: 'hsample',
                      turnId: 'trn_sample',
                      turnSeq: 4,
                      path: hunk.path,
                      line: hunk.line,
                      added: 1,
                      removed: [hunk.removed],
                      state: 'live',
                      thisTurn: true,
                    },
                  ],
                },
              ]
            : [],
        } as T;
      }
      // The space's own usage and timeline, the same numbers as Activity and Spaces today.
      if (path === 'ai.usage')
        return {
          turns: scriptOf(i.spaceId!).usage.map((u) => ({
            model: u.model,
            usage: { [u.model]: { input: u.input, output: u.output } },
            costUsd: u.costUsd,
            startedAt: sampleHour(u.hour),
          })),
        } as T;
      if (path === 'spaces.timeline')
        return scriptOf(i.spaceId!).moments.map((m, n, all) => ({
          seq: all.length - n,
          at: sampleHour(m.hour),
          text: m.text,
          tone: m.tone,
        })) as T;
      if (path === 'ai.timeline') {
        const s = get(i.spaceId!);
        const chapter =
          s.chapters.find((c) => c.id === i.chapterId) ?? s.chapters.find((c) => c.status === 'open')!;
        const entries = s.entries.filter(
          (e) => e.chapterId === chapter.id && (i.afterSeq === undefined || e.seq > i.afterSeq),
        );
        const timeline: Timeline = {
          chapter,
          chapters: s.chapters,
          entries,
          lastSeq: entries.at(-1)?.seq ?? i.afterSeq ?? 0,
          live: { ...s.live, waiting: [...s.live.waiting] },
          cards: cardsOf(i.spaceId!),
        };
        return timeline as T;
      }
      if (path === 'chapters.asks') return (asks.get(i.chapterId!) ?? []) as T;
      if (path === 'ai.commands') return SAMPLE_COMMANDS as T;
      if (path === 'askTabs.list') return (tabs.get(i.spaceId!) ?? []) as T;
      if (path === 'chapters.search') {
        const { text } = input as { text: string };
        const hits = [...spaces.values()].flatMap((s) =>
          s.entries
            .filter(
              (e) =>
                (e.kind === 'user' || e.kind === 'assistant') &&
                e.text.toLowerCase().includes(text.toLowerCase()),
            )
            .map((e) => {
              const c = s.chapters.find((x) => x.id === e.chapterId)!;
              return { chapterId: c.id, spaceId: i.spaceId, seq: c.seq, title: c.title, snippet: e.text };
            }),
        );
        return hits as T;
      }
      throw new Error(`The sample data has no ${path}.`);
    },
    async write<T>(path: BridgeWrite, input: unknown): Promise<T> {
      if (path === 'inbox.answer') {
        const { cardId, ...answer } = input as {
          cardId: string;
          choice?: number;
          text?: string;
          allow?: boolean;
        };
        for (const list of cards.values())
          for (const c of list) if (c.id === cardId) Object.assign(c, { state: 'answered', answer });
        return {} as T;
      }
      const i = input as {
        spaceId: string;
        text?: string;
        now?: boolean;
        waitingId?: string;
        model?: string;
        effort?: string;
        mode?: 'editor' | 'ai';
      };
      if (path === 'askTabs.ask' || path === 'askTabs.close') {
        const { tabId, text } = input as { tabId: string; text?: string };
        for (const [sid, list] of tabs) {
          const tab = list.find((t) => t.id === tabId);
          if (!tab) continue;
          if (path === 'askTabs.close') {
            tabs.set(
              sid,
              list.filter((t) => t.id !== tabId),
            );
            return { ok: true } as T;
          }
          const ask = {
            id: `ask${++seq}`,
            question: text!,
            answer: 'This is sample data. In the app, a read-only fork of the session answers here.',
            status: 'done' as const,
            error: null,
            askedAt: Date.now(),
            answeredAt: Date.now(),
          };
          tab.asks.push(ask);
          return { ask } as T;
        }
        throw new Error('That Ask tab is closed.');
      }
      if (path === 'chapters.rename') {
        const { chapterId, title } = input as { chapterId: string; title: string };
        for (const sp of spaces.values()) {
          const c = sp.chapters.find((x) => x.id === chapterId);
          if (c) {
            c.title = title.trim();
            return c as T;
          }
        }
        throw new Error('No such chapter.');
      }
      if (path === 'chapters.ask') {
        const { chapterId, question } = input as { chapterId: string; question: string };
        const ask = {
          id: `ask${++seq}`,
          question,
          answer: 'This is sample data. In the app, a read-only copy of that chapter answers here.',
          status: 'done',
          error: null,
        };
        asks.set(chapterId, [...(asks.get(chapterId) ?? []), ask]);
        return ask as T;
      }
      const s = get(i.spaceId);
      switch (path) {
        case 'chapters.draftHandover':
          return {
            handover: handoverOf(s.id),
            source: 'local',
            note: 'Sample data: no AI wrote this.',
          } as T;
        case 'chapters.start': {
          const { handover, title } = input as { handover: string; title?: string };
          const open = s.chapters.find((c) => c.status === 'open')!;
          open.status = 'closed';
          open.summary = handover;
          const next = chapter(open.seq + 1, title || `Chapter ${open.seq + 1}`, 'open', {
            handover,
            turns: 0,
          });
          s.chapters.push(next);
          s.entries.push(entry(next.id, 'system', `Chapter ${next.seq} started from a handover.`));
          s.live = {
            ...s.live,
            context: { ...s.live.context, used: 20_000, percent: 2 },
            suggestNewChapter: false,
          };
          return next as T;
        }
        case 'ai.send': {
          if (s.live.status !== 'idle' && !i.now) {
            const waiting = { id: `w${++seq}`, text: i.text!, at: Date.now() };
            s.live.waiting.push(waiting);
            return { waiting } as T;
          }
          if (s.live.status === 'idle') startTurn(s, i.text!);
          return { waiting: null } as T;
        }
        case 'ai.editMessage': {
          // The sample folds what came after the message and sends the new text (D22.1).
          const { seq: from } = input as { seq: number };
          const open = s.chapters.find((c) => c.status === 'open')!;
          const to = s.entries.at(-1)?.seq ?? from;
          s.entries.push(
            entry(open.id, 'system', 'You edited a message. The earlier attempt is kept above it.', {
              rollback: { from, to, turns: ['sample-turn'], files: [firstFile(s.id)], fileCount: 1 },
            }),
          );
          startTurn(s, i.text!);
          return { waiting: null } as T;
        }
        case 'ai.revertAttempt': {
          const open = s.chapters.find((c) => c.status === 'open')!;
          const { seq: mark } = input as { seq: number };
          s.entries.push(
            entry(open.id, 'system', "Reverted the earlier attempt's changes in 1 file.", {
              revertedAttempt: mark,
            }),
          );
          return {
            reverted: 1,
            kept: 0,
            paths: [firstFile(s.id)],
            undoUntil: Date.now() + 10_000,
          } as T;
        }
        case 'ai.undoRevertAttempt': {
          const open = s.chapters.find((c) => c.status === 'open')!;
          const { seq: mark } = input as { seq: number };
          s.entries.push(
            entry(open.id, 'system', "Undid the revert. The earlier attempt's changes are back in 1 file.", {
              undidRevert: mark,
            }),
          );
          return { restored: [firstFile(s.id)], kept: [] } as T;
        }
        case 'ai.cancelWaiting': {
          const w = s.live.waiting.find((x) => x.id === i.waitingId);
          s.live.waiting = s.live.waiting.filter((x) => x.id !== i.waitingId);
          return { text: w?.text ?? '' } as T;
        }
        case 'ai.sendNow': {
          // Pushed into the running turn: it shows in the conversation where it went in.
          const w = s.live.waiting.find((x) => x.id === i.waitingId);
          s.live.waiting = s.live.waiting.filter((x) => x.id !== i.waitingId);
          const open = s.chapters.find((c) => c.status === 'open')!;
          if (w) s.entries.push(entry(open.id, 'user', w.text, {}, s.live.turnId ?? 'sample-turn'));
          return { ok: true } as T;
        }
        case 'ai.stop':
          if (s.live.status !== 'idle') finishTurn(s, 'stopped');
          return { stopped: true } as T;
        case 'ai.setModel':
          s.live = { ...s.live, model: i.model!, effort: i.effort ?? s.live.effort };
          return { ok: true } as T;
        case 'ai.keepHunk':
        case 'ai.revertHunk':
          kept.add(i.spaceId);
          return { ok: true } as T;
        case 'ai.compact':
          s.live = {
            ...s.live,
            context: { ...s.live.context, used: 30_000, percent: 3 },
            suggestNewChapter: false,
          };
          return { queued: false } as T;
        case 'spaces.setMode':
          s.mode = i.mode!;
          return { mode: i.mode } as T;
        case 'askTabs.open': {
          const list = tabs.get(i.spaceId) ?? [];
          if (list.length >= 4) throw new Error('A space has up to 4 Ask tabs. Close one first.');
          const tab: AskTabData = {
            id: `atb${++seq}`,
            spaceId: i.spaceId,
            title: list.length ? `Ask ${list.length + 1}` : 'Ask',
            createdAt: Date.now(),
            asks: [],
            busy: false,
          };
          tabs.set(i.spaceId, [...list, tab]);
          return tab as T;
        }
        case 'ai.attach':
          return {
            path: `.strukt/local/attachments/${(input as { name: string }).name}`,
            name: (input as { name: string }).name,
            size: 0,
          } as T;
        case 'ai.takeOver':
          s.live = { ...s.live, takenOver: true };
          return { command: ['claude', '--resume', 'sample'], cwd: '/sample' } as T;
        case 'ai.handBack':
          s.live = { ...s.live, takenOver: false };
          return { ok: true } as T;
        default:
          throw new Error(`The sample data can't do ${path}.`);
      }
    },
  };
}
export type SampleBridge = ReturnType<typeof createSampleBridge>;
