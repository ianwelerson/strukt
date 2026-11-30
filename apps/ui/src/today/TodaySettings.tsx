/**
 * Settings › Today: the calendars Today reads (D36.14). A calendar address goes to the engine's
 * Keychain and never comes back to the window. The calendars on this Mac are asked for only when
 * you turn them on, and a denied permission says where to allow it.
 */
import { Button, Input, Label, Toggle } from '@strukt/ui-kit';
import { useEffect, useState } from 'react';
import v from '../views/Views.module.css';

interface Source {
  id: string;
  kind: 'ics' | 'eventkit' | 'mcp';
  name: string;
  enabled: boolean;
  host: string | null;
  calendars: string[];
  lastSyncAt: number | null;
  lastError: string | null;
  notes: string[];
}

const CARD_LABELS: Record<string, string> = {
  calendar: 'Connect your calendar',
  calendar_error: 'Your calendar isn’t syncing',
  mentions: 'See who mentions you',
};

type MacState = Awaited<ReturnType<NonNullable<typeof window.strukt>['macCalendars']>>;

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

const hiddenOf = (values: Record<string, unknown>) =>
  Array.isArray(values['today.hiddenCards']) ? (values['today.hiddenCards'] as string[]) : [];

export function TodaySettings() {
  const [sources, setSources] = useState<Source[] | null>(null);
  const [mac, setMac] = useState<MacState | null>(null);
  const [name, setName] = useState('Work');
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState<string[]>([]);
  const bridge = typeof window !== 'undefined' ? window.strukt : undefined;

  const load = async () => {
    if (!bridge) return;
    try {
      setSources(await bridge.query<Source[]>('calendar.list'));
      setMac(await bridge.macCalendars('status'));
      setHidden(hiddenOf(await bridge.query<Record<string, unknown>>('settings.get', {})));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    const b = window.strukt;
    if (!b) return;
    void Promise.all([
      b.query<Source[]>('calendar.list'),
      b.macCalendars('status'),
      b.query<Record<string, unknown>>('settings.get', {}),
    ])
      .then(([list, state, values]) => {
        setSources(list);
        setMac(state);
        setHidden(hiddenOf(values));
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  if (!bridge) return null;
  const macSource = sources?.find((s) => s.kind === 'eventkit');
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p className={v.desc}>
        Today reads your calendars to plan your day around meetings. Events stay on this Mac, and Strukt never
        changes them.
      </p>
      {error ? <p className={v.desc}>{error}</p> : null}
      <div className={v.fgroup}>
        <Label>Calendars</Label>
        {mac?.available ? (
          <div className={v.frow}>
            <div className={v.fl}>
              <b>Use calendars on this Mac</b>
              <small>
                {mac.authorization === 'denied' || mac.authorization === 'write_only'
                  ? 'Strukt isn’t allowed to read your calendars.'
                  : 'Every account in the Calendar app. macOS asks you once.'}
              </small>
            </div>
            {mac.authorization === 'denied' || mac.authorization === 'write_only' ? (
              <Button size="sm" onClick={() => void bridge.openPrivacySettings('calendars')}>
                Open System Settings
              </Button>
            ) : (
              <Toggle
                checked={Boolean(macSource?.enabled) && mac.authorization === 'authorized'}
                aria-label="Use calendars on this Mac"
                disabled={busy}
                onChange={(on) =>
                  void run(async () => {
                    if (on) {
                      await bridge.write('calendar.addMac', {});
                      await bridge.macCalendars('request');
                    } else if (macSource) await bridge.write('calendar.remove', { id: macSource.id });
                  })
                }
              />
            )}
          </div>
        ) : null}
        {macSource && mac?.authorization === 'authorized' && mac.calendars.length ? (
          <div className={v.frow}>
            <div className={v.fl}>
              <b>Which calendars</b>
              <small>None picked reads all of them.</small>
            </div>
            <div className={v.frowStack}>
              {mac.calendars.map((c) => (
                <label key={c.id}>
                  <input
                    type="checkbox"
                    checked={macSource.calendars.includes(c.id)}
                    onChange={(e) =>
                      void run(() =>
                        bridge.write('calendar.addMac', {
                          calendars: e.target.checked
                            ? [...macSource.calendars, c.id]
                            : macSource.calendars.filter((x) => x !== c.id),
                        }),
                      ).then(() => bridge.macCalendars('sync'))
                    }
                  />
                  {c.title}
                  {c.source ? <small> {c.source}</small> : null}
                </label>
              ))}
            </div>
          </div>
        ) : null}
        {(sources ?? [])
          .filter((s) => s.kind === 'ics')
          .map((s) => (
            <div key={s.id} className={v.frow}>
              <div className={v.fl}>
                <b>{s.name}</b>
                <small>
                  {[
                    s.host,
                    s.lastError ?? (s.lastSyncAt ? `Read ${ago(s.lastSyncAt)}` : 'Not read yet'),
                    ...s.notes,
                  ]
                    .filter(Boolean)
                    .join('. ')}
                </small>
              </div>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void run(() => bridge.write('calendar.remove', { id: s.id }))}
              >
                Remove
              </Button>
            </div>
          ))}
        <div className={v.frow}>
          <div className={v.fl}>
            <b>Add a calendar address</b>
            <small>
              The secret address in iCal format from Google Calendar, iCloud or Outlook. It’s kept in your
              Keychain.
            </small>
          </div>
        </div>
        <div className={v.frow}>
          <Input aria-label="Calendar name" value={name} onChange={(e) => setName(e.target.value)} />
          <Input
            type="password"
            autoComplete="off"
            aria-label="Calendar address"
            placeholder="https://calendar.example.com/…/basic.ics"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
          <Button
            size="sm"
            variant="primary"
            disabled={busy || !address.trim() || !name.trim()}
            onClick={() =>
              void run(async () => {
                await bridge.write('calendar.add', { name: name.trim(), address: address.trim() });
                setAddress('');
              })
            }
          >
            Add
          </Button>
        </div>
        {hidden.length ? (
          <>
            <Label>Hidden on Today</Label>
            {hidden.map((id) => (
              <div key={id} className={v.frow}>
                <div className={v.fl}>
                  <b>{CARD_LABELS[id] ?? id}</b>
                  <small>You hid this card on Home.</small>
                </div>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      bridge.write('settings.set', {
                        key: 'today.hiddenCards',
                        value: hidden.filter((x) => x !== id),
                        scope: { scope: 'global' },
                      }),
                    )
                  }
                >
                  Show again
                </Button>
              </div>
            ))}
          </>
        ) : null}
        {sources?.length ? (
          <div className={v.frow}>
            <small>
              Calendars are read every 10 minutes, every 30 in low-bandwidth mode, and not at all offline.
            </small>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void run(() => bridge.write('calendar.sync', {}))}
            >
              Read now
            </Button>
          </div>
        ) : null}
      </div>
    </>
  );
}
