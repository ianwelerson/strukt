import { describe, expect, it, vi } from 'vitest';
import type { StruktChannel } from '../src/channel';
import { activate, fileDraft, relativePath, selectionDraft } from '../src/extension';
import { COMMANDS, MANIFEST } from '../src/manifest';
import { fakeVscode, makeDocument, Selection, Uri } from './fake-vscode';

const folder = '/spaces/fix-login';
const uri = (p: string) => Uri.parse(`vscode-remote://127.0.0.1:5000${folder}/${p}`);

function channel(answers: Partial<Record<string, unknown>> = {}) {
  const request = vi.fn(async (method: string) => {
    const answer = answers[method];
    if (answer instanceof Error) throw answer;
    return answer;
  });
  return { request, onEvent: vi.fn(() => ({ dispose() {} })) } as unknown as StruktChannel & {
    request: typeof request;
  };
}

describe('strukt-vscode', () => {
  it('declares every command it registers', () => {
    const vs = fakeVscode();
    activate(vs.api, channel(), { folder });
    const declared = MANIFEST.contributes.commands.map((c) => c.command).sort();
    for (const id of vs.commands.keys()) expect(declared).toContain(id);
  });

  it('knows paths inside the space only', () => {
    expect(relativePath(folder, uri('src/a.ts'))).toBe('src/a.ts');
    expect(relativePath(`${folder}/`, uri('src/a.ts'))).toBe('src/a.ts');
    expect(relativePath(folder, Uri.parse('vscode-remote://h/spaces/fix-login-2/a.ts'))).toBeUndefined();
  });

  it('sends the selection to the AI box, never straight to the AI', async () => {
    const vs = fakeVscode();
    const ch = channel({ 'ai.draft': { drafted: true } });
    activate(vs.api, ch, { folder });
    vs.setEditor(
      makeDocument(uri('src/price.ts'), 'a\nconst x = 1;\nconst y = 2;\nb'),
      new Selection(1, 0, 3, 0),
    );
    await vs.run(COMMANDS.sendSelection);
    expect(ch.request).toHaveBeenCalledWith('ai.draft', {
      text: selectionDraft('src/price.ts', 2, 3, 'typescript', 'const x = 1;\nconst y = 2;\n'),
    });
    expect(selectionDraft('a.ts', 2, 3, 'ts', 'x\n')).toBe('In `a.ts`, lines 2–3:\n\n```ts\nx\n```\n\n');
    expect(selectionDraft('a.md', 4, 4, 'md', 'use ```js')).toContain('````md\n');
  });

  it('opens Create ticket in the app with the selection, never filing it itself', async () => {
    const vs = fakeVscode();
    const ch = channel({ 'ticket.draft': { opened: true } });
    activate(vs.api, ch, { folder });
    vs.setEditor(
      makeDocument(uri('src/price.ts'), 'a\n// TODO: round the yearly price up\nconst y = 2;\nb'),
      new Selection(1, 0, 3, 0),
    );
    await vs.run(COMMANDS.createTicket);
    expect(ch.request).toHaveBeenCalledWith('ticket.draft', {
      title: 'round the yearly price up',
      description: selectionDraft(
        'src/price.ts',
        2,
        3,
        'typescript',
        '// TODO: round the yearly price up\nconst y = 2;\n',
      ),
    });
    // Code makes no title; no selection gives the file.
    vs.setEditor(makeDocument(uri('src/a.ts'), 'const x = 1;'), new Selection(0, 0, 0, 12));
    await vs.run(COMMANDS.createTicket);
    expect(ch.request).toHaveBeenLastCalledWith('ticket.draft', expect.objectContaining({ title: '' }));
    vs.setEditor(makeDocument(uri('src/a.ts'), 'abc'));
    await vs.run(COMMANDS.createTicket);
    expect(ch.request).toHaveBeenLastCalledWith('ticket.draft', {
      title: '',
      description: 'In `src/a.ts`.\n',
    });
    expect(MANIFEST.contributes.menus['editor/context']).toContainEqual({
      command: COMMANDS.createTicket,
      group: 'strukt@3',
    });
  });

  it('does nothing without a selection, and says when the draft fails', async () => {
    const vs = fakeVscode();
    const ch = channel({ 'ai.draft': new Error('No AI here') });
    activate(vs.api, ch, { folder });
    vs.setEditor(makeDocument(uri('src/a.ts'), 'abc'));
    await vs.run(COMMANDS.sendSelection);
    expect(ch.request).not.toHaveBeenCalledWith('ai.draft', expect.anything());
    await vs.run(COMMANDS.askAboutFile);
    expect(ch.request).toHaveBeenCalledWith('ai.draft', { text: fileDraft('src/a.ts') });
    expect(vs.messages[0]).toMatchObject({ kind: 'error', text: expect.stringContaining('No AI here') });
  });
});
