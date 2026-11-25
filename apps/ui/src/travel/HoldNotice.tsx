import { Button } from '@strukt/ui-kit';
import { Clock, Hourglass, MemoryStick, Plane, Wallet } from 'lucide-react';
import { clsx } from 'clsx';
import { useState } from 'react';
import { clock, useTravel, type TurnHold } from './useTravel';
import t from './Travel.module.css';

/** "next", "2nd", "3rd", "11th": a place in the line for a work slot. */
export function placeInLine(place: number): string {
  if (place <= 1) return 'next';
  const teen = place % 100 >= 11 && place % 100 <= 13;
  const end = teen ? 'th' : (['th', 'st', 'nd', 'rd'][place % 10] ?? 'th');
  return `${place}${end}`;
}

const usd = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: n < 100 ? 2 : 0 })}`;

/**
 * Above the message box when the space's turns wait: offline, a usage limit (with Carry on now
 * on plans that have limits), or a work slot while Pace work by memory is off. On a space's
 * Overview, which has no message box, it says where the send button is.
 */
export function HoldNotice({
  hold,
  agent,
  overview = false,
}: {
  hold: TurnHold | null | undefined;
  agent: string;
  overview?: boolean;
}) {
  const there = overview ? ' in the AI view' : '';
  const carryOn = useTravel((s) => s.carryOn);
  const [busy, setBusy] = useState(false);
  // Dismiss hides this usage pause only: a later one (another reset time) shows again.
  const [dismissed, setDismissed] = useState<number | null>(null);
  if (!hold) return null;
  if (hold.reason === 'memory')
    return (
      <div className={t.hold} role="status">
        <MemoryStick aria-hidden="true" />
        <span>
          Memory on this Mac is {hold.level}. Strukt&apos;s next step waits here until it recovers. Send now
          {there} sends it anyway.
        </span>
      </div>
    );
  if (hold.reason === 'slot')
    return (
      <div className={t.hold} role="status">
        <Hourglass aria-hidden="true" />
        <span>
          Waiting for a work slot, {placeInLine(hold.place)} in line. It starts by itself when one is free.
          Send now{there} starts it anyway.
        </span>
      </div>
    );
  if (hold.reason === 'budget')
    return (
      <div className={t.hold} role="status">
        <Wallet aria-hidden="true" />
        <span>
          {hold.scope === 'app' ? 'The monthly AI budget' : "This project's monthly AI budget"} of{' '}
          {usd(hold.limitUsd)} is reached. Messages wait here until you raise it or carry on once.
        </span>
      </div>
    );
  if (hold.reason === 'offline')
    return (
      <div className={clsx(t.hold, t.holdOffline)} role="status">
        <Plane aria-hidden="true" />
        <span>
          You&apos;re offline. Messages wait here and go by themselves when the connection is back. Send
          anyway{there} sends one now.
        </span>
      </div>
    );
  if (dismissed === hold.until) return null;
  return (
    <div className={t.hold} role="status">
      <Clock aria-hidden="true" />
      <span>
        {hold.unlimited
          ? `${agent} is rate limited. Strukt tries again at ${clock(hold.until)}.`
          : hold.resetsAt
            ? `${agent}'s ${hold.limit} is used up. This space carries on at ${clock(hold.until)}, when it resets.`
            : `${agent}'s ${hold.limit} is used up. Strukt tries again at ${clock(hold.until)}.`}
      </span>
      <Button
        size="sm"
        loading={busy}
        onClick={async () => {
          setBusy(true);
          await carryOn(hold.provider);
          setBusy(false);
        }}
      >
        Carry on now
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setDismissed(hold.until)}>
        Dismiss
      </Button>
    </div>
  );
}
