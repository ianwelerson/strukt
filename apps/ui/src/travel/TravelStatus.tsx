import { Button, Dialog, Pill } from '@strukt/ui-kit';
import { Inbox, Plane } from 'lucide-react';
import { useState } from 'react';
import shell from '../shell/Shell.module.css';
import { age, clock, useTravel } from './useTravel';
import t from './Travel.module.css';

/**
 * The status bar's Travel items: red ✈ Offline, amber ✈ Low bandwidth, the Outbox count and
 * the low-bandwidth suggestion. Offline and the Outbox show whatever the Travel mode feature
 * says, because they hold your actions.
 */
export function TravelStatusItems({ travelOn }: { travelOn: boolean }) {
  const status = useTravel((s) => s.status);
  const setOutboxOpen = useTravel((s) => s.setOutboxOpen);
  const [suggest, setSuggest] = useState(false);
  return (
    <>
      {status.offline ? (
        <button
          type="button"
          className={shell.click}
          style={{ color: 'var(--red-tx)' }}
          title={`Offline since ${clock(status.connectivity.since)}. Local work goes on. Turns wait and actions go to the Outbox.`}
          onClick={() => setOutboxOpen(true)}
        >
          <Plane aria-hidden="true" />
          Offline
        </button>
      ) : status.lowBandwidth ? (
        <button
          type="button"
          className={shell.click}
          style={{ color: 'var(--yellow-tx)' }}
          title="Low-bandwidth mode: local-only work, one space at a time, trackers paused."
          onClick={() => setOutboxOpen(true)}
        >
          <Plane aria-hidden="true" />
          Low bandwidth
        </button>
      ) : null}
      {status.outbox > 0 ? (
        <button
          type="button"
          className={shell.click}
          title="Actions waiting for a connection"
          onClick={() => setOutboxOpen(true)}
        >
          <Inbox aria-hidden="true" />
          Outbox {status.outbox}
        </button>
      ) : null}
      {travelOn && status.suggestion ? (
        <button
          type="button"
          className={shell.click}
          style={{ color: 'var(--yellow-tx)' }}
          onClick={() => setSuggest(true)}
        >
          <Plane aria-hidden="true" />
          Calls keep timing out
        </button>
      ) : null}
      <SuggestDialog open={suggest} onClose={() => setSuggest(false)} text={status.suggestion?.text ?? ''} />
    </>
  );
}

function SuggestDialog({ open, onClose, text }: { open: boolean; onClose: () => void; text: string }) {
  const setLowBandwidth = useTravel((s) => s.setLowBandwidth);
  const dismiss = useTravel((s) => s.dismissSuggestion);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Turn on low-bandwidth mode?"
      description={text}
      width={440}
      footer={
        <>
          <Button
            onClick={() => {
              void dismiss();
              onClose();
            }}
          >
            Not now
          </Button>
          <Button
            variant="primary"
            icon={<Plane />}
            onClick={() => {
              void setLowBandwidth(true);
              onClose();
            }}
          >
            Turn on
          </Button>
        </>
      }
    >
      <p className={t.empty}>
        Requirements are never skipped. Turn it off in Settings › Travel or from the status bar when the
        connection is good again.
      </p>
    </Dialog>
  );
}

/**
 * The pill screens show while offline or in low-bandwidth mode, with the age of their data:
 * red ✈ Offline or amber ✈ Low bandwidth.
 */
export function TravelPill({ area }: { area: 'work' | 'spaces' | 'reviews' }) {
  const status = useTravel((s) => s.status);
  if (!status.offline && !status.lowBandwidth) return null;
  const at = status.dataAge[area];
  return (
    <span title={`Read ${age(at)}`} className={t.icon}>
      <Pill tone={status.offline ? 'red' : 'yellow'}>
        <Plane aria-hidden="true" />
        {status.offline ? 'Offline' : 'Low bandwidth'}
        {at ? `, data from ${age(at)}` : ''}
      </Pill>
    </span>
  );
}
