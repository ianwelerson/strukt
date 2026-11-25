import { clsx } from 'clsx';
/**
 * The dashboard's range and filter bar (decision 13): each control the spec declares, bound to
 * one of its vars. The spec's value is the default everyone gets. Your choice stays on this Mac.
 */
import { Button, Label, Segmented, Select, Tooltip } from '@strukt/ui-kit';
import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import type { ControlView } from './useDashboardResults';
import { dashboardStyles as styles } from '@strukt/ui-kit/builder';

const UNIT: Record<string, [string, string]> = {
  m: ['min', 'min'],
  h: ['hour', 'hours'],
  d: ['day', 'days'],
  w: ['week', 'weeks'],
};

/** `24h` → "24 hours", `1w` → "1 week". */
export function spanText(span: string): string {
  const m = /^(\d+)([mhdw])$/.exec(span);
  if (!m) return span;
  const n = Number(m[1]);
  const [one, many] = UNIT[m[2]!]!;
  return `${n} ${n === 1 ? one : many}`;
}

/** What a control's value reads as: "7 days", "Production", "All". */
export function valueText(c: ControlView['control'], value: string): string {
  if (c.kind === 'range') return spanText(value);
  return c.options.find((o) => o.value === value)?.label ?? 'All';
}

export function ControlsBar({
  controls,
  onChange,
}: {
  controls: ControlView[];
  onChange: (vars: Record<string, string | null>) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!controls.length) return null;
  const changed = controls.filter((c) => c.value !== c.default);
  const run = async (vars: Record<string, string | null>) => {
    setBusy(true);
    setError(null);
    try {
      await onChange(vars);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={clsx(styles.bar, styles.barScroll)} role="group" aria-label="Range and filters">
      {controls.map(({ control: c, value }) => (
        <div key={c.var} className={styles.ctl}>
          <Label>{c.label}</Label>
          {c.kind === 'range' ? (
            <Segmented
              label={c.label}
              value={value}
              disabled={busy}
              onChange={(v) => void run({ [c.var]: v })}
              options={c.options.map((o) => ({ value: o, label: spanText(o) }))}
            />
          ) : (
            <Select
              label={c.label}
              value={value}
              disabled={busy}
              onChange={(v) => void run({ [c.var]: v })}
              options={[{ value: '', label: 'All' }, ...c.options]}
            />
          )}
        </div>
      ))}
      {changed.length ? (
        <Tooltip
          content={`Back to ${changed.map((c) => valueText(c.control, c.default)).join(', ')}. Your choice is kept on this Mac only.`}
        >
          <Button
            size="sm"
            variant="ghost"
            icon={<RotateCcw size={14} />}
            disabled={busy}
            onClick={() => void run(Object.fromEntries(changed.map((c) => [c.control.var, null])))}
          >
            Reset to default
          </Button>
        </Tooltip>
      ) : null}
      {error ? (
        <span className={styles.barErr} role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
