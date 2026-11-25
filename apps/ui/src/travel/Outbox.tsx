import { Button, Dialog, Pill, type Tone } from '@strukt/ui-kit';
import { Plane, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { age, useTravel, type OutboxItem } from './useTravel';
import t from './Travel.module.css';

const STATE: Record<OutboxItem['state'], { label: string; tone: Tone }> = {
  waiting: { label: 'Waiting', tone: 'yellow' },
  sending: { label: 'Sending', tone: 'blue' },
  sent: { label: 'Sent', tone: 'green' },
  failed: { label: 'Refused', tone: 'red' },
  unsure: { label: 'May have gone', tone: 'orange' },
  discarded: { label: 'Discarded', tone: 'muted' },
};

/** What the confirmation says Send does, per kind. Marking ready and pushes stay yours. */
const SEND_SAYS: Record<string, string> = {
  push: 'Pushes the branch now.',
  open_pr: 'Runs the checks, pushes the exact commit and opens a draft PR.',
  update_pr: 'Runs the checks and pushes the newer commits to the PR.',
  update_branch: 'Rebases on the base, runs the checks and force-pushes safely.',
  retarget: "Rebases onto the new base, force-pushes safely and changes the PR's base.",
  mark_ready: 'Marks the PR ready for review. Reviewers are notified.',
  rerequest_review: 'Asks the reviewers to review again.',
  handoff_comment: 'Posts the hand-off comment on the ticket.',
  status_move: "Moves the item's status in the tracker.",
  post_review: 'Posts your review on the code host.',
};

/** The confirm button's words, per kind: what leaving the Mac does for this one item. */
const SEND_BUTTON: Record<string, string> = {
  push: 'Push',
  open_pr: 'Open the draft PR',
  update_pr: 'Update the PR',
  update_branch: 'Update the branch',
  retarget: 'Change the base',
  mark_ready: 'Mark ready',
  rerequest_review: 'Ask again',
  handoff_comment: 'Post the comment',
  status_move: 'Move it',
  post_review: 'Post the review',
};

/** The Outbox: actions waiting for a connection, each sent only after you confirm it. */
export function OutboxDialog() {
  const open = useTravel((s) => s.outboxOpen);
  const setOpen = useTravel((s) => s.setOutboxOpen);
  const items = useTravel((s) => s.outbox);
  const offline = useTravel((s) => s.status.offline);
  const error = useTravel((s) => s.error);
  const check = useTravel((s) => s.check);
  const discard = useTravel((s) => s.discard);
  const [confirm, setConfirm] = useState<OutboxItem | null>(null);
  const [discarding, setDiscarding] = useState<OutboxItem | null>(null);
  const [checking, setChecking] = useState(false);
  const shown = items.filter((i) => i.state !== 'discarded');
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Outbox"
        description="Actions waiting for a connection. Sent one by one after you approve them."
        width={560}
        footer={
          <Button variant="primary" onClick={() => setOpen(false)}>
            Done
          </Button>
        }
      >
        {offline ? (
          <div className={t.offline} role="status">
            <Plane aria-hidden="true" className={t.bad} />
            <span>You&apos;re offline. Send comes back when the connection does.</span>
            <Button
              size="sm"
              icon={<RefreshCw />}
              loading={checking}
              onClick={async () => {
                setChecking(true);
                await check();
                setChecking(false);
              }}
            >
              Check again
            </Button>
          </div>
        ) : null}
        {error ? <p className={t.error}>{error}</p> : null}
        {shown.length ? (
          <div className={t.list}>
            {shown.map((item) => (
              <OutboxRow
                key={item.id}
                item={item}
                offline={offline}
                onSend={() => setConfirm(item)}
                onDiscard={() => setDiscarding(item)}
              />
            ))}
          </div>
        ) : (
          <p className={t.empty}>Empty. Nothing is waiting to be sent.</p>
        )}
      </Dialog>
      <SendDialog item={confirm} onClose={() => setConfirm(null)} />
      <DiscardDialog
        item={discarding}
        onClose={() => setDiscarding(null)}
        onDiscard={(id) => void discard(id)}
      />
    </>
  );
}

function OutboxRow({
  item,
  offline,
  onSend,
  onDiscard,
}: {
  item: OutboxItem;
  offline: boolean;
  onSend: () => void;
  onDiscard: () => void;
}) {
  const state = STATE[item.state];
  return (
    <div className={t.item}>
      <div>
        <b>{item.title}</b>
        {item.detail ? <small>{item.detail}</small> : null}
        <small>
          {item.state === 'sent' ? `Sent ${age(item.sentAt)}` : `Asked for ${age(item.createdAt)}`}
        </small>
        {item.lastError && item.state !== 'sent' ? <small className={t.error}>{item.lastError}</small> : null}
      </div>
      <div className={t.actions}>
        <Pill tone={state.tone} dot>
          {state.label}
        </Pill>
        {item.action ? (
          <>
            <Button size="sm" onClick={onDiscard}>
              Discard
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={offline}
              title={offline ? 'Waiting for the connection' : undefined}
              onClick={onSend}
            >
              {item.action === 'again' ? 'Send again…' : 'Send…'}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

/** The same confirmation the action always had, before anything leaves the Mac. */
function SendDialog({ item, onClose }: { item: OutboxItem | null; onClose: () => void }) {
  const send = useTravel((s) => s.send);
  const [busy, setBusy] = useState(false);
  if (!item) return null;
  const again = item.action === 'again';
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`${item.title}?`}
      description={again ? 'It was refused before. This tries once more.' : 'This one leaves this Mac now.'}
      width={460}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              await send(item.id, again);
              setBusy(false);
              onClose();
            }}
          >
            {again ? 'Send again' : (SEND_BUTTON[item.kind] ?? 'Send')}
          </Button>
        </>
      }
    >
      <p className={t.empty}>
        {SEND_SAYS[item.kind] ?? 'Sends it now.'} {item.detail} The other items stay in the Outbox.
        {item.state === 'unsure' ? ' Strukt stopped while sending this, so check the host first.' : ''}
      </p>
    </Dialog>
  );
}

/** Discard asks first: the action never leaves this Mac, and it can't come back. */
function DiscardDialog({
  item,
  onClose,
  onDiscard,
}: {
  item: OutboxItem | null;
  onClose: () => void;
  onDiscard: (id: string) => void;
}) {
  if (!item) return null;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Discard it?"
      description={item.title}
      width={460}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            onClick={() => {
              onDiscard(item.id);
              onClose();
            }}
          >
            Discard
          </Button>
        </>
      }
    >
      <p className={t.empty}>
        It won&apos;t be sent, and it leaves the Outbox for good. Your work in the space stays.
      </p>
    </Dialog>
  );
}
