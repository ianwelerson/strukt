/**
 * The workbench's notifications and status messages, shown as Strukt's notices. Inside Strukt
 * the workbench's own toasts and status bar are hidden (style.css, LAYOUT_DEFAULTS), so the
 * frame tells the app about each one, in Strukt's words, and leaves out what Strukt already
 * says itself or what doesn't apply in Strukt. The app shows them beside the editor and sends
 * back the button you pick (`strukt-editor-notice-act`).
 */

export const NOTICE_MESSAGE = 'strukt-editor-notice';
export const NOTICE_ACT_MESSAGE = 'strukt-editor-notice-act';

export interface NoticeMessage {
  type: typeof NOTICE_MESSAGE;
  id: string;
  /** `notice`: a notification. `status`: the workbench's status bar message (git fetching…). */
  kind: 'notice' | 'status';
  severity: 'info' | 'warning' | 'error';
  text: string;
  /** Who said it (an extension's name), when known. */
  source: string | null;
  /** Its buttons, by label, in order. */
  actions: string[];
  /** It shows progress (an install, a download). */
  progress: boolean;
  /** It went away: the app drops it. */
  closed: boolean;
}

/** A button you picked on a notice, or its close. */
export interface NoticeAct {
  type: typeof NOTICE_ACT_MESSAGE;
  id: string;
  action?: number;
  close?: true;
}

export function parseNoticeAct(data: unknown): NoticeAct | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const m = data as Record<string, unknown>;
  if (m.type !== NOTICE_ACT_MESSAGE || typeof m.id !== 'string' || !/^[ns]\d{1,9}$/.test(m.id))
    return undefined;
  if (m.close === true) return { type: NOTICE_ACT_MESSAGE, id: m.id, close: true };
  if (Number.isInteger(m.action) && (m.action as number) >= 0 && (m.action as number) < 16)
    return { type: NOTICE_ACT_MESSAGE, id: m.id, action: m.action as number };
  return undefined;
}

/**
 * Notices Strukt leaves out: it says these itself, or they don't apply in Strukt.
 * - Publish, sync and upstream prompts: pushes go through Strukt's Open a draft PR flow.
 * - Recommended extensions: Strukt installs extensions from your settings and keeps agent
 *   extensions out of the editor.
 * - Workspace trust: a space is your own worktree, trusted.
 * - Surveys and telemetry: off in Strukt.
 * - File icon theme release notes: updated quietly.
 */
const LEFT_OUT: readonly RegExp[] = [
  /would you like to (publish|sync)/i,
  /has no (upstream|remote|tracking) branch/i,
  /\bpublish (the )?branch\b/i,
  /recommended extensions?/i,
  /\brecommends? (the )?['"]?[\w .-]+['"]? extension/i,
  /restricted mode|trust the authors/i,
  /\bsurvey\b|\btelemetry\b/i,
  /new version of [\w -]*icons/i,
];

export function leftOut(text: string): boolean {
  return LEFT_OUT.some((re) => re.test(text));
}

/**
 * Strukt's wording: one plain line or two, no "Error:" prefix or trailing period runs, the
 * editor's own name for itself. Long messages are cut.
 */
export function noticeText(raw: string): string {
  const text = raw
    .replace(/\s+/g, ' ')
    .replace(/^(Error|Warning|Info):\s*/i, '')
    .replace(/\.{2,}$/, '…')
    .trim();
  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}

/** The workbench's severities (Ignore 0, Info 1, Warning 2, Error 3) in Strukt's words. */
export function severityOf(severity: number): NoticeMessage['severity'] {
  return severity >= 3 ? 'error' : severity === 2 ? 'warning' : 'info';
}

/** What the frame needs of a notification in the workbench's model. */
export interface NotificationItem {
  severity: number;
  message: { raw: string };
  source: string | undefined;
  actions: { primary?: readonly { label: string; run(): unknown }[] } | undefined;
  hasProgress: boolean;
  onDidChangeContent(listener: () => void): unknown;
  onDidClose(listener: () => void): unknown;
  close(): void;
}

interface NotificationsModel {
  readonly notifications: readonly NotificationItem[];
  onDidChangeNotification(listener: (e: { kind: number; item: NotificationItem }) => void): unknown;
  onDidChangeStatusMessage(
    listener: (e: { kind: number; item: { message: string | { raw?: string } } }) => void,
  ): unknown;
}

/** The model's change kinds: ADD 0, CHANGE 1, EXPAND_COLLAPSE 2, REMOVE 3. Status: ADD 0, REMOVE 1. */
const ADD = 0;

/**
 * Follows the workbench's notifications and status messages and posts each as a notice. Returns
 * what runs a button you picked in the app.
 */
export function bridgeNotices(model: NotificationsModel, post: (message: NoticeMessage) => void) {
  let next = 0;
  const live = new Map<string, NotificationItem>();
  const message = (id: string, item: NotificationItem, closed = false): NoticeMessage => ({
    type: NOTICE_MESSAGE,
    id,
    kind: 'notice',
    severity: severityOf(item.severity),
    text: noticeText(item.message.raw),
    source: item.source ?? null,
    actions: (item.actions?.primary ?? []).map((a) => a.label).slice(0, 4),
    progress: item.hasProgress,
    closed,
  });
  const follow = (item: NotificationItem) => {
    if (leftOut(item.message.raw)) {
      // Closed after the model finished adding it.
      queueMicrotask(() => item.close());
      return;
    }
    const id = `n${++next}`;
    live.set(id, item);
    post(message(id, item));
    item.onDidChangeContent(() => live.has(id) && post(message(id, item)));
    item.onDidClose(() => {
      if (!live.delete(id)) return;
      post(message(id, item, true));
    });
  };
  model.notifications.forEach(follow);
  model.onDidChangeNotification((e) => {
    if (e.kind === ADD) follow(e.item);
  });
  let status: string | null = null;
  model.onDidChangeStatusMessage((e) => {
    const raw = typeof e.item.message === 'string' ? e.item.message : (e.item.message.raw ?? '');
    if (status) post({ ...statusMessage(status, ''), closed: true });
    status = e.kind === ADD && raw.trim() && !leftOut(raw) ? `s${++next}` : null;
    if (status) post(statusMessage(status, raw));
  });
  return (act: NoticeAct) => {
    const item = live.get(act.id);
    if (!item) return;
    if (act.close) item.close();
    else if (act.action !== undefined) {
      void item.actions?.primary?.[act.action]?.run();
      item.close();
    }
  };
}

function statusMessage(id: string, raw: string): NoticeMessage {
  return {
    type: NOTICE_MESSAGE,
    id,
    kind: 'status',
    severity: 'info',
    text: noticeText(raw),
    source: null,
    actions: [],
    progress: false,
    closed: false,
  };
}
