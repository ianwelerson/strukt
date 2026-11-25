/**
 * The workbench's notifications as Strukt's notices (apps/editor-frame/src/notices.ts): the
 * editor's own toasts are hidden inside Strukt, so its messages show here, at the editor's
 * bottom right, in the app's look, with their buttons. The status bar's message (fetching,
 * indexing) shows as a quiet line in the same place.
 */
import { Button } from '@strukt/ui-kit';
import { CircleAlert, Info, LoaderCircle, TriangleAlert, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import styles from './EditorNotices.module.css';
import { useEditorPool } from './pool';

export interface EditorNotice {
  id: string;
  kind: 'notice' | 'status';
  severity: 'info' | 'warning' | 'error';
  text: string;
  source: string | null;
  actions: string[];
  progress: boolean;
  closed: boolean;
}

/** How long an info notice with no buttons stays. Warnings, errors and ones with buttons stay. */
export const INFO_NOTICE_MS = 8000;
/** At most this many notices per editor; older ones give way. */
const MAX_NOTICES = 3;

const SEVERITIES = new Set(['info', 'warning', 'error']);

/** Narrows an untrusted `strukt-editor-notice` message from a frame. */
export function parseEditorNotice(data: unknown): EditorNotice | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const m = data as Record<string, unknown>;
  if (m.type !== 'strukt-editor-notice') return undefined;
  if (typeof m.id !== 'string' || !/^[ns]\d{1,9}$/.test(m.id)) return undefined;
  if (m.kind !== 'notice' && m.kind !== 'status') return undefined;
  if (typeof m.severity !== 'string' || !SEVERITIES.has(m.severity)) return undefined;
  if (typeof m.text !== 'string') return undefined;
  const actions = Array.isArray(m.actions)
    ? m.actions
        .filter((a): a is string => typeof a === 'string')
        .map((a) => a.slice(0, 60))
        .slice(0, 4)
    : [];
  return {
    id: m.id,
    kind: m.kind,
    severity: m.severity as EditorNotice['severity'],
    text: m.text.slice(0, 300),
    source: typeof m.source === 'string' ? m.source.slice(0, 80) : null,
    actions,
    progress: m.progress === true,
    closed: m.closed === true,
  };
}

interface NoticesState {
  /** Notices by space, oldest first. */
  bySpace: Record<string, EditorNotice[]>;
  /** The status bar's message by space. */
  status: Record<string, EditorNotice | undefined>;
  receive(spaceId: string, notice: EditorNotice): void;
  dismiss(spaceId: string, id: string): void;
}

export const useEditorNotices = create<NoticesState>()((set) => ({
  bySpace: {},
  status: {},
  receive(spaceId, notice) {
    set((s) => {
      if (notice.kind === 'status') {
        const current = s.status[spaceId];
        if (notice.closed && current?.id !== notice.id) return {};
        return { status: { ...s.status, [spaceId]: notice.closed ? undefined : notice } };
      }
      const list = (s.bySpace[spaceId] ?? []).filter((n) => n.id !== notice.id);
      const next = notice.closed
        ? list
        : [...list, notice].slice(-MAX_NOTICES).sort((a, b) => order(a.id) - order(b.id));
      return { bySpace: { ...s.bySpace, [spaceId]: next } };
    });
  },
  dismiss(spaceId, id) {
    set((s) => ({
      bySpace: { ...s.bySpace, [spaceId]: (s.bySpace[spaceId] ?? []).filter((n) => n.id !== id) },
    }));
  },
}));

const order = (id: string) => Number(id.slice(1));

const ICON = { info: Info, warning: TriangleAlert, error: CircleAlert } as const;

function Notice({
  notice,
  onAct,
  onClose,
}: {
  notice: EditorNotice;
  onAct: (action: number) => void;
  onClose: () => void;
}) {
  const Icon = notice.progress ? LoaderCircle : ICON[notice.severity];
  // An info notice with nothing to do goes by itself, as Strukt's own do.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (notice.severity !== 'info' || notice.actions.length || notice.progress) return;
    const timer = setTimeout(() => close.current(), INFO_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice.severity, notice.actions.length, notice.progress]);
  return (
    <div
      className={styles.notice}
      data-severity={notice.severity}
      role={notice.severity === 'error' ? 'alert' : 'status'}
    >
      <Icon className={notice.progress ? styles.spin : undefined} size={15} aria-hidden />
      <div className={styles.body}>
        <span>{notice.text}</span>
        {notice.source ? <span className={styles.source}>{notice.source}</span> : null}
        {notice.actions.length ? (
          <div className={styles.acts}>
            {notice.actions.map((label, i) => (
              <Button
                key={label}
                size="sm"
                variant={i === 0 ? 'primary' : 'default'}
                onClick={() => onAct(i)}
              >
                {label}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      <Button size="sm" variant="ghost" icon={<X size={14} />} aria-label="Close" onClick={onClose} />
    </div>
  );
}

/** The notices of the editor on screen, over its bottom right corner. */
export function EditorNotices({ send }: { send: (spaceId: string, message: unknown) => void }) {
  const active = useEditorPool((s) => s.active);
  const rect = useEditorPool((s) => s.rect);
  const notices = useEditorNotices((s) => (active ? s.bySpace[active] : undefined));
  const status = useEditorNotices((s) => (active ? s.status[active] : undefined));
  const dismiss = useEditorNotices((s) => s.dismiss);
  if (!active || !rect || (!notices?.length && !status)) return null;
  const act = (id: string, message: { action?: number; close?: true }) => {
    send(active, { type: 'strukt-editor-notice-act', id, ...message });
    dismiss(active, id);
  };
  return (
    <div
      className={styles.stack}
      style={{
        right: window.innerWidth - (rect.left + rect.width) + 12,
        bottom: window.innerHeight - (rect.top + rect.height) + 12,
      }}
      aria-label="Editor notices"
    >
      {(notices ?? []).map((n) => (
        <Notice
          key={n.id}
          notice={n}
          onAct={(action) => act(n.id, { action })}
          onClose={() => act(n.id, { close: true })}
        />
      ))}
      {status ? (
        <div className={styles.status} role="status">
          <LoaderCircle className={styles.spin} size={13} aria-hidden />
          {status.text}
        </div>
      ) : null}
    </div>
  );
}
