import { describe, expect, it, vi } from 'vitest';
import {
  bridgeNotices,
  leftOut,
  noticeText,
  parseNoticeAct,
  severityOf,
  type NoticeMessage,
  type NotificationItem,
} from './notices';

/** A notification as the workbench's model holds it. */
function item(raw: string, over: Partial<NotificationItem> = {}) {
  const closeListeners: (() => void)[] = [];
  const changeListeners: (() => void)[] = [];
  const run = vi.fn();
  const it: NotificationItem & { run: typeof run; change: () => void } = {
    severity: 1,
    message: { raw },
    source: undefined,
    actions: { primary: [{ label: 'Open', run }] },
    hasProgress: false,
    onDidChangeContent: (l) => changeListeners.push(l),
    onDidClose: (l) => closeListeners.push(l),
    close: vi.fn(() => closeListeners.forEach((l) => l())),
    run,
    change: () => changeListeners.forEach((l) => l()),
    ...over,
  };
  return it;
}

function model(initial: NotificationItem[] = []) {
  let onAdd: (e: { kind: number; item: NotificationItem }) => void = () => {};
  let onStatus: (e: { kind: number; item: { message: string } }) => void = () => {};
  return {
    notifications: initial,
    onDidChangeNotification: (l: typeof onAdd) => (onAdd = l),
    onDidChangeStatusMessage: (l: typeof onStatus) => (onStatus = l),
    add: (i: NotificationItem) => onAdd({ kind: 0, item: i }),
    status: (kind: number, message: string) => onStatus({ kind, item: { message } }),
  };
}

describe("the workbench's notices", () => {
  it('says them in Strukt words and cuts long ones', () => {
    expect(noticeText('Error:   The file   could not be saved..')).toBe('The file could not be saved…');
    expect(noticeText('x'.repeat(400))).toHaveLength(300);
    expect(severityOf(3)).toBe('error');
    expect(severityOf(2)).toBe('warning');
    expect(severityOf(1)).toBe('info');
  });

  it('leaves out what Strukt says itself or what does not apply in Strukt', () => {
    expect(leftOut("The branch 'fix' has no remote branch. Would you like to publish this branch?")).toBe(
      true,
    );
    expect(leftOut('Do you want to install the recommended extensions for this repository?')).toBe(true);
    expect(leftOut('The file could not be saved.')).toBe(false);
  });

  it('posts each notification, its changes and its close, and runs the button you pick', async () => {
    const m = model();
    const posted: NoticeMessage[] = [];
    const act = bridgeNotices(m, (msg) => posted.push(msg));
    const saved = item('Error: The file could not be saved.', { severity: 3 });
    m.add(saved);
    expect(posted[0]).toMatchObject({
      id: 'n1',
      kind: 'notice',
      severity: 'error',
      text: 'The file could not be saved.',
      actions: ['Open'],
      closed: false,
    });
    saved.change();
    expect(posted).toHaveLength(2);
    act({ type: 'strukt-editor-notice-act', id: 'n1', action: 0 });
    expect(saved.run).toHaveBeenCalled();
    expect(saved.close).toHaveBeenCalled();
    expect(posted.at(-1)).toMatchObject({ id: 'n1', closed: true });
  });

  it('closes a notice it leaves out without posting it', async () => {
    const m = model();
    const posted: NoticeMessage[] = [];
    bridgeNotices(m, (msg) => posted.push(msg));
    const publish = item('Would you like to publish this branch?');
    m.add(publish);
    await Promise.resolve();
    expect(posted).toEqual([]);
    expect(publish.close).toHaveBeenCalled();
  });

  it("posts the status bar's message and takes it away", () => {
    const m = model();
    const posted: NoticeMessage[] = [];
    bridgeNotices(m, (msg) => posted.push(msg));
    m.status(0, 'Fetching from origin…');
    expect(posted[0]).toMatchObject({ kind: 'status', text: 'Fetching from origin…', closed: false });
    m.status(1, 'Fetching from origin…');
    expect(posted.at(-1)).toMatchObject({ id: posted[0]!.id, closed: true });
  });

  it('takes only well-formed acts from the app', () => {
    expect(parseNoticeAct({ type: 'strukt-editor-notice-act', id: 'n2', action: 1 })).toEqual({
      type: 'strukt-editor-notice-act',
      id: 'n2',
      action: 1,
    });
    expect(parseNoticeAct({ type: 'strukt-editor-notice-act', id: 'n2', close: true })?.close).toBe(true);
    expect(parseNoticeAct({ type: 'strukt-editor-notice-act', id: '<x>', action: 1 })).toBeUndefined();
    expect(parseNoticeAct({ type: 'strukt-editor-notice-act', id: 'n2', action: 99 })).toBeUndefined();
  });
});
