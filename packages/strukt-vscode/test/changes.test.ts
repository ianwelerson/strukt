import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StruktChannel } from '../src/channel';
import { askWhyDraft, EXPLORER_REFRESH, hunkLines, hunkTitle, turnFinished } from '../src/changes';
import { activate } from '../src/extension';
import { AI_CHANGES_VIEW, COMMANDS, MANIFEST } from '../src/manifest';
import type { AiHunk, AiHunks } from '../src/protocol';
import { fakeVscode, makeDocument, Uri, type FakeDocument } from './fake-vscode';

const folder = '/spaces/fix-login';
const uri = (p: string) => Uri.parse(`vscode-remote://127.0.0.1:5000${folder}/${p}`);

const hunk = (over: Partial<AiHunk> = {}): AiHunk => ({
  id: 'h1',
  turnId: 'trn_4',
  turnSeq: 4,
  path: 'src/price.ts',
  line: 3,
  added: 2,
  removed: ['const b = 2\n'],
  state: 'live',
  thisTurn: true,
  ...over,
});

function model(hunks: AiHunk[]): AiHunks {
  const files = new Map<string, AiHunk[]>();
  for (const h of hunks) files.set(h.path, [...(files.get(h.path) ?? []), h]);
  return {
    available: true,
    turn: { id: 'trn_4', seq: 4, running: false },
    agent: 'Claude',
    files: [...files].map(([path, list]) => ({ path, hunks: list })),
  };
}

function setup(hunks: AiHunk[], answers: Record<string, unknown> = {}, refreshMs = 60_000) {
  let current = model(hunks);
  const events: ((e: Record<string, unknown>) => void)[] = [];
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'changes.hunks') return current;
    const a = answers[method];
    if (typeof a === 'function') return (a as (p: unknown) => unknown)(params);
    if (a instanceof Error) throw a;
    return a;
  });
  const channel = {
    request,
    onEvent: (l: (typeof events)[number]) => {
      events.push(l);
      return { dispose() {} };
    },
  } as unknown as StruktChannel;
  const vs = fakeVscode();
  const disposable = activate(vs.api, channel, { folder, refreshMs: refreshMs });
  return {
    vs,
    request,
    disposable,
    set: (next: AiHunk[], turn?: AiHunks['turn']) =>
      (current = { ...model(next), ...(turn ? { turn } : {}) }),
    emit: () => events.forEach((l) => l({ type: 'strukt-ext-event', event: 'changes' })),
    visible: (on: boolean) =>
      events.forEach((l) => l({ type: 'strukt-ext-event', event: 'visibility', visible: on })),
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const lensTitles = async (vs: ReturnType<typeof fakeVscode>, doc: FakeDocument) =>
  ((await vs.codeLensProviders[0]!.provideCodeLenses(doc)) as { command: { title: string } }[]).map(
    (l) => l.command.title,
  );

let cleanup: { dispose(): void } | undefined;
afterEach(() => cleanup?.dispose());

describe('AI changes in the editor', () => {
  it('words the bar like the mock and the Ask why draft plainly', () => {
    expect(hunkTitle('Claude', { turnSeq: 4, state: 'live' })).toBe('◆ Claude changed this in turn 4');
    expect(hunkTitle('Claude', { turnSeq: 4, state: 'edited' })).toBe(
      '◆ Claude changed this in turn 4, you edited it since',
    );
    expect(askWhyDraft({ path: 'a.ts', line: 3, added: 2, turnSeq: 4 })).toBe(
      'Why did you change `a.ts` at lines 3–4 in turn 4?',
    );
    expect(askWhyDraft({ path: 'a.ts', line: 3, added: 0, turnSeq: 4 })).toContain('at line 3 ');
    expect(hunkLines({ line: 3, added: 2 }, 10)).toEqual({ from: 2, to: 3 });
    expect(hunkLines({ line: 11, added: 0 }, 10)).toEqual({ from: 9, to: 9 });
  });

  it("lists the AI's files under Source Control, this turn apart from earlier turns", async () => {
    const t = setup([hunk(), hunk({ id: 'h2', path: 'src/money.ts', turnSeq: 2, thisTurn: false })]);
    cleanup = t.disposable;
    await settle();
    // A view, never a source control of its own: the space's only repository is the real one.
    expect(t.vs.sourceControls).toEqual([]);
    expect(MANIFEST.contributes.views.scm).toEqual([{ id: AI_CHANGES_VIEW, name: 'AI changes' }]);
    type Item = { label: unknown; description?: string; command?: unknown };
    const tree = t.vs.trees.get(AI_CHANGES_VIEW)! as unknown as {
      getChildren(n?: unknown): unknown[];
      getTreeItem(n: unknown): Item;
    };
    expect(t.vs.treeViews.get(AI_CHANGES_VIEW)?.description).toBe('2 changes by Claude');
    const groups = tree.getChildren();
    expect(groups.map((g) => tree.getTreeItem(g).label)).toEqual(['This turn (turn 4)', 'Earlier turns']);
    const files = (n: number) =>
      tree.getChildren(groups[n]).map((f) => (tree.getTreeItem(f).label as Uri).path);
    expect(files(0)).toEqual([`${folder}/src/price.ts`]);
    expect(files(1)).toEqual([`${folder}/src/money.ts`]);
    // A click opens the workbench's own diff editor (a native tab), not a drawn one.
    const open = tree.getTreeItem(tree.getChildren(groups[0])[0]).command as {
      command: string;
      arguments: [Uri, Uri, string, { preview: boolean }];
    };
    expect(open.command).toBe('vscode.diff');
    expect(open.arguments[0].scheme).toBe('strukt-turn');
    expect(open.arguments[0].query).toContain('side=before');
    expect(open.arguments[1].path).toBe(`${folder}/src/price.ts`);
    expect(open.arguments[2]).toBe('price.ts (turn 4)');
    expect(open.arguments[3].preview).toBe(true);
  });

  it('highlights the AI lines and puts Keep, Revert and Ask why above each hunk', async () => {
    const t = setup([hunk(), hunk({ id: 'h3', line: 9, added: 0, removed: ['gone\n'] })]);
    cleanup = t.disposable;
    const doc = makeDocument(uri('src/price.ts'), Array.from({ length: 12 }, (_, i) => `l${i}`).join('\n'));
    t.vs.setEditor(doc);
    await settle();
    const last = (type: unknown) => t.vs.decorations.filter((d) => d.type === type).at(-1)!;
    const types = [...new Set(t.vs.decorations.map((d) => d.type))];
    const [added, removed] = types.map(
      (ty) => last(ty).ranges as { range: { start: { line: number }; end: { line: number } } }[],
    );
    expect(added!.map((r) => [r.range.start.line, r.range.end.line])).toEqual([[2, 3]]);
    expect(removed!.map((r) => r.range.start.line)).toEqual([8]);
    expect(await lensTitles(t.vs, doc)).toEqual([
      '◆ Claude changed this in turn 4',
      'Keep',
      'Revert',
      'Ask why',
      '◆ Claude changed this in turn 4',
      'Keep',
      'Revert',
      'Ask why',
    ]);
    // Another file has no bars.
    expect(await lensTitles(t.vs, makeDocument(uri('src/other.ts'), 'x'))).toEqual([]);
  });

  it('offers no Revert on lines you edited since', async () => {
    const t = setup([hunk({ state: 'edited' })]);
    cleanup = t.disposable;
    await settle();
    const doc = makeDocument(uri('src/price.ts'), 'a\nb\nc\nd');
    expect(await lensTitles(t.vs, doc)).toEqual([
      '◆ Claude changed this in turn 4, you edited it since',
      'Keep',
      'Ask why',
    ]);
  });

  it('keeps, reverts (saving your edits first) and asks why through Strukt', async () => {
    const t = setup([hunk()], {
      'changes.keep': { kept: true },
      'changes.revert': { path: 'src/price.ts' },
      'ai.draft': { drafted: true },
    });
    cleanup = t.disposable;
    await settle();
    await t.vs.run(COMMANDS.keepHunk, 'h1');
    expect(t.request).toHaveBeenCalledWith('changes.keep', { hunkId: 'h1' });

    const doc = makeDocument(uri('src/price.ts'), 'x');
    doc.isDirty = true;
    (t.vs.api.workspace.textDocuments as unknown as FakeDocument[]).push(doc);
    await t.vs.run(COMMANDS.revertHunk, 'h1');
    expect(doc.isDirty).toBe(false);
    expect(t.request).toHaveBeenCalledWith('changes.revert', { hunkId: 'h1' });

    await t.vs.run(COMMANDS.askWhy, 'h1');
    expect(t.request).toHaveBeenCalledWith('ai.draft', {
      text: 'Why did you change `src/price.ts` at lines 3–4 in turn 4?',
    });
    // Unknown hunks do nothing.
    t.request.mockClear();
    await t.vs.run(COMMANDS.revertHunk, 'nope');
    expect(t.request).not.toHaveBeenCalled();
  });

  it("says why a revert didn't happen", async () => {
    const t = setup([hunk()], {
      'changes.revert': new Error("You changed these lines, so Strukt won't revert them."),
    });
    cleanup = t.disposable;
    await settle();
    await t.vs.run(COMMANDS.revertHunk, 'h1');
    expect(t.vs.messages.at(-1)).toMatchObject({
      kind: 'error',
      text: expect.stringContaining("won't revert"),
    });
  });

  it('stops polling Strukt while its editor is hidden, and catches up when shown', async () => {
    vi.useFakeTimers();
    try {
      const t = setup([hunk()], { 'run.status': { state: 'stopped', lines: [], lastSeq: 0 } }, 1_000);
      cleanup = t.disposable;
      await vi.advanceTimersByTimeAsync(10);
      const polls = () => t.request.mock.calls.filter((c) => c[0] !== 'ai.draft').length;
      t.visible(false);
      const before = polls();
      await vi.advanceTimersByTimeAsync(10_000);
      // Ten seconds behind another space: not one request.
      expect(polls()).toBe(before);
      t.visible(true);
      await vi.advanceTimersByTimeAsync(10);
      const methods = t.request.mock.calls.slice(before).map((c) => c[0]);
      expect(methods).toEqual(expect.arrayContaining(['changes.hunks', 'ai.log', 'run.status']));
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves editors without AI changes alone when you switch tabs', async () => {
    const t = setup([hunk()]);
    cleanup = t.disposable;
    await settle();
    const before = t.vs.decorations.length;
    // A file the AI never touched: nothing set, so the workbench has nothing to redraw.
    for (let i = 0; i < 5; i++) t.vs.setEditor(makeDocument(uri(`src/other-${i}.ts`), 'x'));
    expect(t.vs.decorations.length).toBe(before);
    // The AI's file is highlighted, and cleared once when its changes are kept.
    t.vs.setEditor(makeDocument(uri('src/price.ts'), 'a\nb\nc\nd'));
    const lit = t.vs.decorations.length;
    expect(lit).toBeGreaterThan(before);
    t.set([]);
    t.emit();
    await settle();
    expect(t.vs.decorations.length).toBe(lit + 3);
  });

  it('refreshes when Strukt says the changes moved, and when you save', async () => {
    const t = setup([hunk()]);
    cleanup = t.disposable;
    await settle();
    t.set([]);
    t.emit();
    await settle();
    const view = () => t.vs.treeViews.get(AI_CHANGES_VIEW)!;
    expect(view().description).toBeUndefined();
    expect(view().message).toBe('No changes by Claude to keep or revert.');
    t.set([hunk({ id: 'h9' })]);
    t.vs.save({});
    await settle();
    expect(view().description).toBe('1 change by Claude');
  });

  it('refreshes the explorer when a turn ends with changes, so new files show at once', async () => {
    const t = setup([], {}, 60_000);
    cleanup = t.disposable;
    t.set([], { id: 'trn_5', seq: 5, running: true });
    await settle();
    t.emit();
    await settle();
    expect(t.vs.executed.some((e) => e.command === EXPLORER_REFRESH)).toBe(false);
    t.set([hunk({ turnId: 'trn_5', turnSeq: 5 })], { id: 'trn_5', seq: 5, running: false });
    t.emit();
    await settle();
    await settle();
    expect(t.vs.executed.filter((e) => e.command === EXPLORER_REFRESH)).toHaveLength(1);
  });

  it("opens the latest turn's diff from Strukt's copies of the files", async () => {
    const t = setup([hunk()], {
      'changes.turn': { turn: { id: 'trn_4', seq: 4, running: false }, paths: ['src/price.ts'] },
      'changes.turnFile': (p: { side: string }) => ({
        exists: true,
        text: p.side === 'before' ? 'old' : 'new',
      }),
    });
    cleanup = t.disposable;
    await settle();
    await t.vs.run(COMMANDS.turnDiff);
    const call = t.vs.executed.find((e) => e.command === 'vscode.changes')!;
    expect(call.args[0]).toBe('Turn 4 changes');
    const [file, before, after] = (call.args[1] as Uri[][])[0]!;
    expect(file!.path).toBe(`${folder}/src/price.ts`);
    expect(before!.toString()).toBe('strukt-turn:///src/price.ts?turn=trn_4&side=before');
    const provider = t.vs.contentProviders.get('strukt-turn')!;
    expect(await provider.provideTextDocumentContent(before)).toBe('old');
    expect(await provider.provideTextDocumentContent(after)).toBe('new');
  });

  it('says when the last turn changed nothing', async () => {
    const t = setup([], { 'changes.turn': { turn: { id: 'trn_4', seq: 4, running: false }, paths: [] } });
    cleanup = t.disposable;
    await settle();
    await t.vs.run(COMMANDS.turnDiff);
    expect(t.vs.messages.at(-1)).toMatchObject({
      kind: 'info',
      text: 'Claude changed no files in its last turn.',
    });
  });
});

describe('opening the turn diff when a turn ends', () => {
  const hunk = { thisTurn: true } as AiHunk;
  const after = (turn: AiHunks['turn'], hunks: AiHunk[] = [hunk]): AiHunks => ({
    available: true,
    turn,
    agent: 'Claude',
    files: hunks.length ? [{ path: 'a.ts', hunks }] : [],
  });
  const t = (id: string, running: boolean) => ({ id, seq: 1, running });

  it('opens it once the running turn ends with changes', () => {
    expect(turnFinished(t('t1', true), after(t('t1', false)))).toBe(true);
    // A turn that started and ended between two looks.
    expect(turnFinished(t('t0', false), after(t('t1', false)))).toBe(true);
    expect(turnFinished(null, after(t('t1', false)))).toBe(true);
  });

  it('leaves it shut otherwise', () => {
    // The first look, still running, already seen, no changes left.
    expect(turnFinished(undefined, after(t('t1', false)))).toBe(false);
    expect(turnFinished(t('t1', true), after(t('t1', true)))).toBe(false);
    expect(turnFinished(t('t1', false), after(t('t1', false)))).toBe(false);
    expect(turnFinished(t('t1', true), after(t('t1', false), []))).toBe(false);
    expect(turnFinished(t('t1', true), after(t('t1', false), [{ thisTurn: false } as AiHunk]))).toBe(false);
  });
});
