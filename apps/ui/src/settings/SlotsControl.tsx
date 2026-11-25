import { catalogEntry } from '@strukt/shared/browser';
import { InfoTip, NumberField, Select } from '@strukt/ui-kit';
import s from './SlotsControl.module.css';

export type SlotsMode = 'auto' | 'fixed';

const MODE_KEY = 'queue.slots.mode';
/** The setting the number edits in each mode. Both are kept, the field shows the picked one. */
export const SLOTS_NUMBER_KEY: Record<SlotsMode, 'queue.slots.ceiling' | 'queue.slots.fixed'> = {
  auto: 'queue.slots.ceiling',
  fixed: 'queue.slots.fixed',
};

/** The mode choices with their words, from the settings catalog. */
function modeOptions() {
  const ctl = catalogEntry(MODE_KEY)?.control;
  const options = ctl && (ctl.kind === 'select' || ctl.kind === 'segmented') ? ctl.options : [];
  return options.map((o) => ({
    value: String(o.value),
    label: o.label,
    ...(o.hint ? { description: o.hint } : {}),
  }));
}

const NUMBER_LABEL: Record<SlotsMode, string> = { auto: 'Up to', fixed: 'Exactly' };

const HELP: Record<SlotsMode, string> = {
  auto: 'Auto starts more work only while memory has room, up to this many spaces at once.',
  fixed: 'Fixed runs this many spaces at once. Memory can still hold new starts.',
};

/**
 * How many spaces work at once: the mode in a dropdown, and under it the number that mode uses
 * (the ceiling in Auto, the count in Fixed) with − and +. One control wherever slots are set.
 */
export function SlotsControl({
  mode,
  ceiling,
  fixed,
  onMode,
  onNumber,
  wide,
}: {
  mode: SlotsMode;
  ceiling: number | undefined;
  fixed: number | undefined;
  onMode: (mode: SlotsMode) => void;
  /** The number for the picked mode changed: the key it belongs to and the value. */
  onNumber: (key: (typeof SLOTS_NUMBER_KEY)[SlotsMode], value: number) => void;
  /** Fill the width (in a popover) instead of sitting at the row's end (in Settings). */
  wide?: boolean;
}) {
  const label = NUMBER_LABEL[mode];
  return (
    <div className={wide ? `${s.slots} ${s.wide}` : s.slots} data-testid="slots-control">
      <Select
        label="Mode"
        className={s.mode}
        value={mode}
        options={modeOptions()}
        onChange={(m) => m !== mode && onMode(m === 'fixed' ? 'fixed' : 'auto')}
      />
      <span className={s.num}>
        <span className={s.head}>
          <span className={s.lbl}>{label}</span>
          <InfoTip label={`About ${label}`} content={HELP[mode]} />
        </span>
        <NumberField
          label={mode === 'auto' ? 'Most spaces at once' : 'Spaces at once'}
          value={mode === 'auto' ? ceiling : fixed}
          min={1}
          max={16}
          onChange={(n) => onNumber(SLOTS_NUMBER_KEY[mode], n)}
        />
      </span>
    </div>
  );
}
