import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorNotices, parseEditorNotice, useEditorNotices } from '../src/editor/EditorNotices';
import { useEditorPool } from '../src/editor/pool';

const notice = (over: Record<string, unknown> = {}) => ({
  type: 'strukt-editor-notice',
  id: 'n1',
  kind: 'notice',
  severity: 'error',
  text: 'The file could not be saved.',
  source: 'Git',
  actions: ['Retry', 'Open log'],
  progress: false,
  closed: false,
  ...over,
});

beforeEach(() => {
  useEditorNotices.setState({ bySpace: {}, status: {} });
  useEditorPool.setState({ active: 's1', rect: { top: 40, left: 200, width: 800, height: 600 } });
});

describe("the workbench's notices in Strukt", () => {
  it('takes only well-formed notices from a frame', () => {
    expect(parseEditorNotice(notice())).toMatchObject({
      id: 'n1',
      severity: 'error',
      actions: ['Retry', 'Open log'],
    });
    expect(parseEditorNotice(notice({ id: '<img>' }))).toBeUndefined();
    expect(parseEditorNotice(notice({ severity: 'fatal' }))).toBeUndefined();
    expect(parseEditorNotice({ type: 'other' })).toBeUndefined();
  });

  it("shows the editor's notice with its buttons and sends back the one you pick", async () => {
    const send = vi.fn();
    render(<EditorNotices send={send} />);
    act(() => useEditorNotices.getState().receive('s1', parseEditorNotice(notice())!));
    expect(screen.getByRole('alert').textContent).toContain('The file could not be saved.');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(send).toHaveBeenCalledWith('s1', { type: 'strukt-editor-notice-act', id: 'n1', action: 0 });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("drops a notice the editor closed, and shows only the editor on screen's", () => {
    render(<EditorNotices send={vi.fn()} />);
    act(() => {
      useEditorNotices.getState().receive('s2', parseEditorNotice(notice({ id: 'n7' }))!);
      useEditorNotices
        .getState()
        .receive('s1', parseEditorNotice(notice({ id: 'n2', severity: 'warning' }))!);
    });
    expect(screen.getAllByRole('status')).toHaveLength(1);
    act(() =>
      useEditorNotices.getState().receive('s1', parseEditorNotice(notice({ id: 'n2', closed: true }))!),
    );
    expect(screen.queryByRole('status')).toBeNull();
  });

  it("shows the status bar's message while it lasts", () => {
    render(<EditorNotices send={vi.fn()} />);
    const status = notice({
      id: 's3',
      kind: 'status',
      severity: 'info',
      text: 'Fetching from origin…',
      actions: [],
    });
    act(() => useEditorNotices.getState().receive('s1', parseEditorNotice(status)!));
    expect(screen.getByText('Fetching from origin…')).toBeTruthy();
    act(() => useEditorNotices.getState().receive('s1', parseEditorNotice({ ...status, closed: true })!));
    expect(screen.queryByText('Fetching from origin…')).toBeNull();
  });
});
