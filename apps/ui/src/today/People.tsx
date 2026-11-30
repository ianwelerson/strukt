/**
 * People (D36.18): mentions and direct messages from the services you connected. A reply goes
 * into the Outbox and leaves only when you press Send there. Message text is shown as text.
 */
import { Button, Dialog, Panel, PanelRow, RowText, Textarea } from '@strukt/ui-kit';
import { useEffect, useState } from 'react';
import styles from '../home/Home.module.css';
import { clockTime } from './useToday';

interface Message {
  id: string;
  provider: string;
  kind: 'mention' | 'direct' | 'thread';
  author: string;
  text: string;
  url?: string;
  at: number;
  read: boolean;
}

export function PeoplePanel() {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [unread, setUnread] = useState(0);
  const [replying, setReplying] = useState<Message | null>(null);
  const [text, setText] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const bridge = typeof window !== 'undefined' ? window.strukt : undefined;
  const load = async () => {
    if (!bridge) return;
    try {
      const r = await bridge.query<{ messages: Message[]; unread: number }>('people.list');
      setMessages(r.messages);
      setUnread(r.unread);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    const read = () =>
      void window.strukt
        ?.query<{ messages: Message[]; unread: number }>('people.list')
        .then((r) => {
          setMessages(r.messages);
          setUnread(r.unread);
        })
        .catch((e: unknown) => setNote(e instanceof Error ? e.message : String(e)));
    read();
    const off = window.strukt?.onEngineEvent?.((e) => {
      if (e.type === 'people.synced' || e.type === 'outbox.sent') read();
    });
    return () => off?.();
  }, []);
  if (!messages) return null;
  return (
    <Panel
      title="People"
      count={unread || undefined}
      rows={messages.length > 0}
      right={
        <Button size="sm" variant="ghost" onClick={() => void bridge?.write('people.sync', {}).then(load)}>
          Read new
        </Button>
      }
      aria-label="People"
    >
      {note ? <p className={styles.lo}>{note}</p> : null}
      {messages.slice(0, 8).map((m) => (
        <PanelRow key={m.id}>
          <RowText
            title={m.text.replace(/\s+/g, ' ').slice(0, 140)}
            meta={`${m.author}, ${m.provider.replace(/^mcp-/, '')}, ${clockTime(m.at)}`}
          />
          {m.url ? (
            <Button size="sm" variant="ghost" onClick={() => window.open(m.url, '_blank', 'noopener')}>
              Open
            </Button>
          ) : null}
          <Button
            size="sm"
            onClick={() => {
              setReplying(m);
              setText('');
              void bridge?.write('people.markRead', { ids: [m.id] });
            }}
          >
            Reply
          </Button>
        </PanelRow>
      ))}
      {!messages.length ? <p className={styles.lo}>No mentions or messages in the last 7 days.</p> : null}
      <Dialog
        open={Boolean(replying)}
        onOpenChange={(o) => (o ? undefined : setReplying(null))}
        title={replying ? `Reply to ${replying.author}` : ''}
        description="The reply waits in the Outbox. It leaves only when you press Send there."
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() =>
                void bridge
                  ?.write<{ text: string }>('people.reply', { messageId: replying!.id, draft: true })
                  .then((r) => setText(r.text))
                  .catch((e: Error) => setNote(e.message))
              }
            >
              Draft with AI
            </Button>
            <span className={styles.grow} />
            <Button variant="ghost" onClick={() => setReplying(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!text.trim()}
              onClick={() =>
                void bridge
                  ?.write('people.reply', { messageId: replying!.id, text: text.trim() })
                  .then(() => {
                    setReplying(null);
                    setNote('The reply waits in the Outbox.');
                  })
                  .catch((e: Error) => setNote(e.message))
              }
            >
              Put in the Outbox
            </Button>
          </>
        }
      >
        {replying ? <blockquote className={styles.lo}>{replying.text.slice(0, 1000)}</blockquote> : null}
        <Textarea aria-label="Reply" rows={5} value={text} onChange={(e) => setText(e.target.value)} />
      </Dialog>
    </Panel>
  );
}
