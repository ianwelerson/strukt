/**
 * Today's dialogs: a meeting's prep and notes (D36.5, D36.16), the standup to copy (D36.6) and
 * End the day (D36.19). Create and Archive ask first. Nothing posts or sends from here: a ticket
 * goes to your tracker only on Create, and offline it waits in the Outbox.
 */
import {
  Button,
  Dialog,
  Input,
  Panel,
  PanelRow,
  Pill,
  RowText,
  Segmented,
  Select,
  StandupDraft,
  Textarea,
} from '@strukt/ui-kit';
import { useEffect, useState } from 'react';
import { useUi } from '../store';
import styles from '../home/Home.module.css';
import { clockTime, NEED_LABEL, useToday, type MeetingLink, type Need } from './useToday';

const bridge = () => window.strukt;

interface Draft {
  id: string;
  title: string;
  body: string;
  owner?: string;
  state: 'draft' | 'created' | 'waiting' | 'dropped';
  created?: { key: string; url?: string };
}

interface Prep {
  event: { uid: string; title: string; start: number; end: number; joinUrl?: string; allDay: boolean };
  links: (MeetingLink & { title?: string; needs?: Need; changed?: string })[];
  notes: string;
  drafts: Draft[];
}

export function TodayDialogs() {
  const dialog = useUi((s) => s.dialog);
  const openDialog = useUi((s) => s.openDialog);
  const close = () => openDialog(null);
  if (dialog?.kind === 'meeting') return <MeetingDialog uid={dialog.uid} onClose={close} />;
  if (dialog?.kind === 'standup') return <StandupDialog onClose={close} />;
  if (dialog?.kind === 'endDay') return <EndDayDialog onClose={close} />;
  return null;
}

function MeetingDialog({ uid, onClose }: { uid: string; onClose: () => void }) {
  const [prep, setPrep] = useState<Prep | null>(null);
  const [notes, setNotes] = useState('');
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Draft | null>(null);
  const load = async () => {
    try {
      const p = await bridge()!.query<Prep>('meetings.context', { uid });
      setPrep(p);
      setNotes(p.notes);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    void window.strukt
      ?.query<Prep>('meetings.context', { uid })
      .then((p) => {
        setPrep(p);
        setNotes(p.notes);
        setError(null);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [uid]);
  const realUid = prep?.event.uid ?? uid;
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={prep?.event.title ?? 'Meeting'}
      width={720}
    >
      {error ? <p className={styles.lo}>{error}</p> : null}
      {prep ? (
        <div className={styles.stack}>
          <p className={styles.lo}>
            {prep.event.allDay ? 'All day' : `${clockTime(prep.event.start)} to ${clockTime(prep.event.end)}`}
            {prep.event.joinUrl ? (
              <>
                {' '}
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => window.open(prep.event.joinUrl, '_blank', 'noopener')}
                >
                  Join
                </Button>
              </>
            ) : null}
          </p>
          <Panel title="What it’s about" count={prep.links.length} rows={prep.links.length > 0}>
            {prep.links.map((l) => (
              <PanelRow key={l.ref}>
                <Pill tone={l.addedBy === 'you' ? 'blue' : 'muted'}>
                  {l.kind === 'pr'
                    ? 'PR'
                    : l.kind === 'space'
                      ? 'Space'
                      : l.kind === 'issue'
                        ? 'Issue'
                        : 'Ticket'}
                </Pill>
                <RowText
                  title={l.title ?? l.label}
                  meta={
                    [l.needs ? NEED_LABEL[l.needs] : null, l.changed ?? null].filter(Boolean).join(', ') ||
                    (l.addedBy === 'you' ? 'You linked it' : 'From the invite')
                  }
                />
                {l.addedBy === 'you' ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void bridge()!
                        .write('meetings.link', { uid: realUid, ref: l.ref, remove: true })
                        .then(load)
                    }
                  >
                    Unlink
                  </Button>
                ) : null}
              </PanelRow>
            ))}
            {!prep.links.length ? (
              <p className={styles.lo}>Nothing in the invite names a ticket, pull request or space.</p>
            ) : null}
          </Panel>
          <div className={styles.fields}>
            <Input
              aria-label="Link to"
              placeholder="A ticket key, a PR link or owner/repo#123"
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
            <Button
              size="sm"
              disabled={!link.trim()}
              onClick={() => {
                const r = link.trim();
                const ref = /^https:\/\/github\.com\/.+\/pull\/\d+/.test(r)
                  ? `pr:${r.toLowerCase()}`
                  : /^[\w.-]+\/[\w.-]+#\d+$/.test(r)
                    ? `issue:${r.toLowerCase()}`
                    : r.toUpperCase();
                void bridge()!
                  .write('meetings.link', { uid: realUid, ref })
                  .then(() => {
                    setLink('');
                    return load();
                  });
              }}
            >
              Link to…
            </Button>
          </div>
          <Panel title="Notes">
            <Textarea
              aria-label="Meeting notes"
              rows={7}
              placeholder="Paste your notes. Lines like - [ ] Do this, Action: that, or Sam will … become ticket drafts."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
            <p className={styles.lo}>Notes stay on this Mac.</p>
            <Button
              size="sm"
              onClick={() =>
                void bridge()!
                  .write('meetings.notes', { uid: realUid, text: notes })
                  .then(load)
                  .catch((e: Error) => setError(e.message))
              }
            >
              Find action items
            </Button>
          </Panel>
          <Panel title="Ticket drafts" count={prep.drafts.length} rows={prep.drafts.length > 0}>
            {prep.drafts.map((d) => (
              <PanelRow key={d.id}>
                <RowText
                  title={d.title}
                  meta={
                    d.state === 'created'
                      ? `Created ${d.created?.key ?? ''}`
                      : d.state === 'waiting'
                        ? 'Waits in the Outbox'
                        : d.owner
                          ? `For ${d.owner}`
                          : 'Draft'
                  }
                />
                {d.state === 'draft' ? (
                  <Button size="sm" onClick={() => setConfirm(d)}>
                    Create
                  </Button>
                ) : null}
              </PanelRow>
            ))}
            {!prep.drafts.length ? <p className={styles.lo}>No drafts yet.</p> : null}
          </Panel>
        </div>
      ) : null}
      <Dialog
        open={Boolean(confirm)}
        onOpenChange={(o) => (o ? undefined : setConfirm(null))}
        title={confirm ? `Create “${confirm.title}”?` : ''}
        description="It goes to your tracker with the note lines it came from. Offline, it waits in the Outbox."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const d = confirm!;
                setConfirm(null);
                void bridge()!
                  .write('meetings.createTicket', { uid: realUid, draftId: d.id })
                  .then(load)
                  .catch((e: Error) => setError(e.message));
              }}
            >
              Create
            </Button>
          </>
        }
      >
        {null}
      </Dialog>
    </Dialog>
  );
}

type Format = 'plain' | 'markdown' | 'chat';

function StandupDialog({ onClose }: { onClose: () => void }) {
  const [format, setFormat] = useState<Format>('plain');
  const [text, setText] = useState('');
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    void bridge()
      ?.query<{ text: string }>('standup.draft', { format })
      .then((r) => setText(r.text))
      .catch((e: Error) => setNote(e.message));
  }, [format]);
  return (
    <Dialog open onOpenChange={(o) => (o ? undefined : onClose())} title="Standup" width={640}>
      <Segmented<Format>
        label="Format"
        value={format}
        onChange={setFormat}
        options={[
          { value: 'plain', label: 'Plain' },
          { value: 'markdown', label: 'Markdown' },
          { value: 'chat', label: 'Chat' },
        ]}
      />
      <StandupDraft
        text={text}
        onCopy={() =>
          void navigator.clipboard.writeText(text).then(
            () => setNote('Copied.'),
            () => setNote('Select the text and press ⌘C to copy it.'),
          )
        }
      />
      {note ? <p className={styles.lo}>{note}</p> : null}
    </Dialog>
  );
}

interface Sheet {
  spaces: { spaceId: string; title: string; status: string; suggested: 'keep' | 'pause' | 'archive' }[];
  outbox: { id: string; title: string }[];
  candidates: { ref: string; title: string }[];
  standup: string;
  travel: boolean;
}

function EndDayDialog({ onClose }: { onClose: () => void }) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [choices, setChoices] = useState<Record<string, 'keep' | 'pause' | 'archive'>>({});
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useToday((s) => s.load);
  useEffect(() => {
    void bridge()
      ?.query<Sheet>('day.sheet')
      .then((s) => {
        setSheet(s);
        setChoices(Object.fromEntries(s.spaces.map((x) => [x.spaceId, x.suggested])));
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  const archiving = sheet?.spaces.filter((s) => choices[s.spaceId] === 'archive') ?? [];
  const finish = () =>
    void bridge()!
      .write('day.end', {
        spaces: Object.entries(choices).map(([spaceId, action]) => ({ spaceId, action })),
        next: next || null,
      })
      .then(() => {
        void load();
        onClose();
      })
      .catch((e: Error) => setError(e.message));
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="End the day"
      description="Nothing here leaves this Mac. Anything that would waits in the Outbox."
      width={720}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Not now
          </Button>
          <Button
            variant="primary"
            disabled={!sheet}
            onClick={() => (archiving.length ? setConfirm(true) : finish())}
          >
            End the day
          </Button>
        </>
      }
    >
      {error ? <p className={styles.lo}>{error}</p> : null}
      {sheet ? (
        <div className={styles.stack}>
          {sheet.travel ? (
            <p className={styles.lo}>Travel mode is on. Get ready to travel is in Settings › Travel.</p>
          ) : null}
          <Panel title="Open spaces" count={sheet.spaces.length} rows={sheet.spaces.length > 0}>
            {sheet.spaces.map((s) => (
              <PanelRow key={s.spaceId}>
                <RowText title={s.title} meta={s.status.replace('_', ' ')} />
                <Segmented<'keep' | 'pause' | 'archive'>
                  label={`What happens to ${s.title}`}
                  value={choices[s.spaceId] ?? 'keep'}
                  onChange={(v) => setChoices({ ...choices, [s.spaceId]: v })}
                  options={[
                    { value: 'keep', label: 'Keep running' },
                    { value: 'pause', label: 'Pause' },
                    { value: 'archive', label: 'Archive' },
                  ]}
                />
              </PanelRow>
            ))}
            {!sheet.spaces.length ? <p className={styles.lo}>No open spaces.</p> : null}
          </Panel>
          {sheet.outbox.length ? (
            <Panel title="Waiting in the Outbox" count={sheet.outbox.length} rows>
              {sheet.outbox.map((o) => (
                <PanelRow key={o.id}>
                  <RowText title={o.title} />
                </PanelRow>
              ))}
            </Panel>
          ) : null}
          <Panel title="Tomorrow’s first item">
            <Select
              label="Tomorrow’s first item"
              value={next}
              onChange={setNext}
              placeholder="Pick one later"
              options={sheet.candidates.map((c) => ({ value: c.ref, label: c.title }))}
            />
          </Panel>
          <StandupDraft text={sheet.standup} />
        </div>
      ) : null}
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Archive ${archiving.length === 1 ? archiving[0]!.title : `${archiving.length} spaces`}?`}
        description="Archiving saves uncommitted work, keeps each branch, removes its folder and frees its ports."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setConfirm(false);
                finish();
              }}
            >
              Archive and end the day
            </Button>
          </>
        }
      >
        {null}
      </Dialog>
    </Dialog>
  );
}
