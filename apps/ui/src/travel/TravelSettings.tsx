import { Button, Label, Toggle } from '@strukt/ui-kit';
import { Check, ChevronRight, Minus, Plane, RefreshCw, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import v from '../views/Views.module.css';
import { age, useTravel, type PrepareReport } from './useTravel';
import t from './Travel.module.css';

type Values = Record<string, unknown>;

/** Reads settings and changes one through the travel procedure the window may call. */
function useTravelSettings() {
  const [values, setValues] = useState<Values | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void window.strukt
      ?.query<Values>('settings.get', {})
      .then(setValues)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  const set = (key: string, value: boolean) => {
    if (!values) return;
    setValues({ ...values, [key]: value });
    void window.strukt
      ?.write('travel.setSetting', { key, value })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  return { values, error, set };
}

const CHECK_NAMES = {
  ticket: 'Ticket',
  dependencies: 'Dependencies',
  base: 'Base branch',
  references: 'Reference copies',
} as const;

/** Settings › Travel, as in the mock: low-bandwidth, the suggestion, Get ready, the Outbox. */
export function TravelSettings() {
  const { values, error, set } = useTravelSettings();
  const status = useTravel((s) => s.status);
  const report = useTravel((s) => s.report);
  const preparing = useTravel((s) => s.preparing);
  const travelError = useTravel((s) => s.error);
  const setLowBandwidth = useTravel((s) => s.setLowBandwidth);
  const prepare = useTravel((s) => s.prepare);
  const catchUp = useTravel((s) => s.catchUp);
  const setOutboxOpen = useTravel((s) => s.setOutboxOpen);
  const [catching, setCatching] = useState(false);
  // The section's settings below say when there is no engine or they are still loading.
  if (!window.strukt || !values) return error ? <p className={v.desc}>{error}</p> : null;
  const newest = Math.max(0, ...Object.values(status.dataAge).map((x) => x ?? 0)) || null;
  return (
    <>
      <p className={v.desc}>Strukt notices offline by itself. Low-bandwidth mode is your switch.</p>
      {error || travelError ? <p className={t.error}>{error ?? travelError}</p> : null}
      <div className={v.fgroup}>
        <Label>Travel mode</Label>
        <Row
          label="Low-bandwidth mode"
          hint="Local-only work, one space at a time, trackers paused. Requirements are never skipped."
        >
          <Toggle
            checked={status.lowBandwidth}
            onChange={(on) => void setLowBandwidth(on)}
            aria-label="Low-bandwidth mode"
          />
        </Row>
        <Row label="Offer it when the connection is slow">
          <Toggle
            checked={values['travel.suggest'] === true}
            onChange={(on) => set('travel.suggest', on)}
            aria-label="Offer it when the connection is slow"
          />
        </Row>
        <Row
          label="Get ready to travel"
          hint="Saves tickets with comments, checks dependencies and refreshes reference copies for every active space."
        >
          <Button
            size="sm"
            icon={<Plane />}
            loading={preparing}
            disabled={status.offline}
            title={status.offline ? 'Needs the connection' : undefined}
            onClick={() => void prepare()}
          >
            Prepare
          </Button>
        </Row>
        {report ? <Report report={report} /> : null}
        <Row label="Outbox" hint="Actions waiting for a connection. Sent one by one after you approve them.">
          {status.outbox ? (
            <Button size="sm" onClick={() => setOutboxOpen(true)}>
              {status.outbox} waiting <ChevronRight aria-hidden="true" />
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setOutboxOpen(true)}>
              Empty
            </Button>
          )}
        </Row>
        <Row
          label="Catch up"
          hint={`Back online, PRs and tracker items are read again at once. Last read ${age(newest)}.`}
        >
          <Button
            size="sm"
            icon={<RefreshCw />}
            loading={catching}
            disabled={status.offline}
            onClick={async () => {
              setCatching(true);
              await catchUp();
              setCatching(false);
            }}
          >
            Catch up now
          </Button>
        </Row>
      </div>
    </>
  );
}

function Report({ report }: { report: PrepareReport }) {
  if (!report.spaces.length)
    return (
      <div className={t.report} aria-label="Get ready to travel report">
        <p className={v.mut}>No active spaces to get ready ({age(report.at)}).</p>
      </div>
    );
  return (
    <div className={t.report} aria-label="Get ready to travel report">
      <p className={v.mut}>
        {report.ok ? 'Ready to go' : 'Some things need you before you go'} ({age(report.at)}).
      </p>
      {report.spaces.map((s) => (
        <div key={s.spaceId}>
          <h4>{s.title}</h4>
          {s.items.map((i) => (
            <div key={i.check} className={t.check}>
              {i.ok === true ? (
                <Check aria-label="Done" className={t.ok} />
              ) : i.ok === false ? (
                <X aria-label="Needs you" className={t.bad} />
              ) : (
                <Minus aria-label="Nothing to do" className={t.none} />
              )}
              <span>
                <b>{CHECK_NAMES[i.check]}:</b> {i.text}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Settings › General, the Mac group: keeping the Mac awake, also through a usage limit. */
export function MacSettings() {
  const { values, error, set } = useTravelSettings();
  // The section's settings below say when there is no engine or they are still loading.
  if (!window.strukt || !values) return error ? <p className={v.desc}>{error}</p> : null;
  return (
    <>
      {error ? <p className={t.error}>{error}</p> : null}
      <div className={v.fgroup}>
        <Label>Mac</Label>
        <Row label="Keep the Mac awake while work runs">
          <Toggle
            checked={values['memory.keepAwake'] === true}
            onChange={(on) => set('memory.keepAwake', on)}
            aria-label="Keep the Mac awake while work runs"
          />
        </Row>
        <Row
          label="Stay awake while a usage limit resets"
          hint="So work carries on when the limit resets overnight."
        >
          <Toggle
            checked={values['memory.keepAwakeThroughLimit'] === true}
            onChange={(on) => set('memory.keepAwakeThroughLimit', on)}
            aria-label="Stay awake while a usage limit resets"
          />
        </Row>
      </div>
    </>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string | undefined; children: ReactNode }) {
  return (
    <div className={v.frow}>
      <div className={v.fl}>
        <b>{label}</b>
        {hint ? <small>{hint}</small> : null}
      </div>
      {children}
    </div>
  );
}
