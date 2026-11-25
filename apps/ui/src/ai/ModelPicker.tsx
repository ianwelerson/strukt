/**
 * The composer's provider, model and effort menu, shared by every chat: a space's, Home's and a
 * project's. One chip shows what the chat runs on; the menu switches any of the three.
 */
import { Chip, Menu, type MenuItem } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { ChevronDown } from 'lucide-react';
import styles from './Ai.module.css';

export interface PickerModel {
  id: string;
  label: string;
  efforts: string[];
  defaultEffort?: string;
}

/**
 * A provider to pick. `unavailable` says why it can't run here (an experimental one, ADR 0034);
 * `gaps` what it can't do yet (D23.6).
 */
export interface PickerProvider {
  id: string;
  label: string;
  unavailable?: string | null;
  gaps?: string[];
}

export interface ModelPickerProps {
  providers: PickerProvider[];
  provider: string;
  models: PickerModel[];
  model: string;
  effort: string | null | undefined;
  effortSupported: boolean;
  onProvider: (id: string) => void;
  onModel: (model: string, effort?: string) => void;
  /** Leaves the provider's name out of the chip (narrow panels). */
  compact?: boolean;
  disabled?: boolean;
  /** Out of the row for now: the composer is too narrow for it. */
  hidden?: boolean;
}

export function ModelPicker({
  providers,
  provider,
  models,
  model,
  effort,
  effortSupported,
  onProvider,
  onModel,
  compact,
  disabled,
  hidden,
}: ModelPickerProps) {
  const current = models.find((m) => m.id === model);
  const shownEffort = effort ?? current?.defaultEffort;
  const providerLabel = providers.find((p) => p.id === provider)?.label;
  const items: MenuItem[] = [
    ...providers.map((p) => ({
      label: p.label,
      current: p.id === provider,
      ...(p.unavailable
        ? { disabled: true, description: p.unavailable }
        : p.gaps?.length
          ? { description: p.gaps.join('. ') }
          : {}),
      onSelect: () => (p.id === provider || p.unavailable ? undefined : onProvider(p.id)),
    })),
    ...models.map((m, i) => ({
      label: m.label,
      current: m.id === model,
      ...(i === 0 && providers.length ? { separatorBefore: true } : {}),
      onSelect: () => onModel(m.id, m.defaultEffort),
    })),
    ...(effortSupported
      ? (current?.efforts ?? []).map((x, i) => ({
          label: `Effort ${x}`,
          current: x === shownEffort,
          ...(i === 0 ? { separatorBefore: true } : {}),
          onSelect: () => onModel(model, x),
        }))
      : []),
  ];
  const brief = [current?.label ?? (model || 'model'), effortSupported ? shownEffort : null]
    .filter(Boolean)
    .join(', ');
  const lead = compact || !providerLabel ? null : providerLabel;
  return (
    <Menu
      trigger={
        <Chip
          asButton
          aria-label="Provider, model and effort"
          disabled={disabled}
          className={clsx(styles.picker, hidden && styles.pickerHidden)}
          data-part="picker"
          {...(hidden ? { 'aria-hidden': true, tabIndex: -1 } : {})}
        >
          <span className={styles.pickerLabel}>
            {lead ? <span className={styles.pickerLead}>{lead} </span> : null}
            {brief}
          </span>
          <ChevronDown aria-hidden />
        </Chip>
      }
      items={items}
    />
  );
}
