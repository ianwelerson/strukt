import { describe, expect, it } from 'vitest';
import { parseHostMessage } from './host';

describe('host messages', () => {
  it('accepts the shown signal and allowlisted commands', () => {
    expect(parseHostMessage({ type: 'strukt-editor-shown' })).toEqual({ type: 'strukt-editor-shown' });
    expect(parseHostMessage({ type: 'strukt-editor-command', command: 'workbench.view.scm' })).toEqual({
      type: 'strukt-editor-command',
      command: 'workbench.view.scm',
    });
    expect(
      parseHostMessage({ type: 'strukt-editor-command', command: 'vscode.open', args: ['/a/b.ts'] }),
    ).toEqual({
      type: 'strukt-editor-command',
      command: 'vscode.open',
      args: ['/a/b.ts'],
    });
    // The strukt-vscode commands the app may run.
    expect(parseHostMessage({ type: 'strukt-editor-command', command: 'strukt.turnDiff' })).toBeTruthy();
  });

  it("takes another space's snippet files", () => {
    const m = { type: 'strukt-editor-user-snippet', name: 'mine.code-snippets', content: '{}' };
    expect(parseHostMessage(m)).toEqual(m);
    expect(parseHostMessage({ ...m, name: '../../x.json' })).toBeUndefined();
  });

  it('ignores anything else', () => {
    expect(parseHostMessage(null)).toBeUndefined();
    expect(parseHostMessage('strukt-editor-shown')).toBeUndefined();
    expect(
      parseHostMessage({ type: 'strukt-editor-command', command: 'workbench.action.terminal.sendSequence' }),
    ).toBeUndefined();
    // The editor's terminal is gone (ADR 0064): the app never drives it.
    expect(
      parseHostMessage({ type: 'strukt-editor-command', command: 'workbench.action.terminal.focus' }),
    ).toBeUndefined();
    expect(
      parseHostMessage({ type: 'strukt-editor-command', command: 'vscode.open', args: 'x' }),
    ).toBeUndefined();
    expect(parseHostMessage({ type: 'other' })).toBeUndefined();
    expect(parseHostMessage({ type: 'strukt-editor-command', command: 'strukt.revertHunk' })).toBeUndefined();
  });

  it('takes settings and keybindings changed in another space, nothing else', () => {
    const message = { type: 'strukt-editor-user-file', file: 'keybindings', content: '[]' };
    expect(parseHostMessage(message)).toEqual(message);
    expect(parseHostMessage({ ...message, file: 'tasks' })).toBeUndefined();
    expect(parseHostMessage({ ...message, content: null })).toBeUndefined();
  });
});
