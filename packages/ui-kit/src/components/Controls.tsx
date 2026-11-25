import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import * as Switch from '@radix-ui/react-switch';
import * as ToggleGroup from '@radix-ui/react-toggle-group';
import { clsx } from 'clsx';
import {
  forwardRef,
  useId,
  type CSSProperties,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import styles from './Controls.module.css';
import { Tooltip } from './Tooltip';

export type Tone = 'green' | 'yellow' | 'blue' | 'purple' | 'red' | 'cyan' | 'orange' | 'muted';
const toneVar = (tone?: Tone): CSSProperties | undefined =>
  tone ? ({ '--tone': `var(--${tone === 'muted' ? 'fg-lo' : tone})` } as CSSProperties) : undefined;

export interface SegmentedOption<T extends string> {
  value: T;
  /** Visible text; leave it out for an icon-only option and give it a `tip`. */
  label?: ReactNode;
  icon?: ReactNode;
  /** Tooltip and accessible name, required when the option has no label. */
  tip?: string;
  /**
   * Shown but not choosable; give a `tip` that says why. It stays focusable so the reason
   * can be read.
   */
  disabled?: boolean;
}

export interface SegmentedProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: readonly SegmentedOption<T>[];
  label: string;
  /** `tiny` is the icon-only switch in dense headers (the sidebar's group toggle). */
  size?: 'md' | 'tiny';
  className?: string;
  /** Nothing to switch between yet: shown, but not usable. */
  disabled?: boolean;
  /**
   * `radio` (the default) for an option or a filter: a radio group. `tabs` for a switch that
   * changes what a region shows (views, panel tabs): a tab list whose tabs name the region in
   * `aria-controls`.
   */
  kind?: 'radio' | 'tabs';
  /** With `kind="tabs"`: the id of the region a tab shows. Defaults to `<value>-panel`. */
  controls?: (value: T) => string;
}

/** A single-choice segmented control; arrow keys move between options, Home and End to the ends. */
export function Segmented<T extends string>(props: SegmentedProps<T>) {
  if (props.kind === 'tabs') return <SegmentedTabs {...props} />;
  return <SegmentedRadio {...props} />;
}

/** The tab form: one tab stop, arrows move and pick, Home and End jump to the ends. */
function SegmentedTabs<T extends string>({
  value,
  onChange,
  options,
  label,
  size = 'md',
  className,
  disabled,
  controls = (v) => `${v}-panel`,
}: SegmentedProps<T>) {
  const usable = options.filter((o) => !o.disabled);
  const move = (e: KeyboardEvent<HTMLButtonElement>) => {
    const at = usable.findIndex((o) => o.value === value);
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = (at + 1) % usable.length;
    else if (e.key === 'ArrowLeft') next = (at - 1 + usable.length) % usable.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = usable.length - 1;
    if (next === null || !usable.length) return;
    e.preventDefault();
    const to = usable[next]!;
    onChange(to.value);
    const list = e.currentTarget.parentElement?.closest('[role="tablist"]') ?? e.currentTarget.parentElement;
    requestAnimationFrame(() =>
      list?.querySelector<HTMLButtonElement>(`[data-value="${CSS.escape(to.value)}"]`)?.focus(),
    );
  };
  return (
    <div
      role="tablist"
      aria-label={label}
      className={clsx(styles.segmented, size === 'tiny' && styles.tiny, disabled && styles.segOff, className)}
    >
      {options.map((o) => {
        const on = o.value === value;
        const item = (
          <button
            key={o.value}
            type="button"
            role="tab"
            data-value={o.value}
            data-state={on ? 'on' : 'off'}
            aria-selected={on}
            aria-controls={controls(o.value)}
            aria-label={o.label ? undefined : o.tip}
            aria-disabled={o.disabled || disabled || undefined}
            tabIndex={on ? 0 : -1}
            className={clsx(styles.segment, o.disabled && styles.segmentOff)}
            onClick={() => !o.disabled && !disabled && !on && onChange(o.value)}
            onKeyDown={move}
          >
            {o.icon}
            {o.label}
          </button>
        );
        return o.tip ? (
          <Tooltip key={o.value} content={o.tip}>
            {item}
          </Tooltip>
        ) : (
          item
        );
      })}
    </div>
  );
}

function SegmentedRadio<T extends string>({
  value,
  onChange,
  options,
  label,
  size = 'md',
  className,
  disabled,
}: SegmentedProps<T>) {
  return (
    <ToggleGroup.Root
      role="radiogroup"
      type="single"
      value={value}
      onValueChange={(v) => v && !options.find((o) => o.value === v)?.disabled && onChange(v as T)}
      aria-label={label}
      disabled={disabled}
      className={clsx(styles.segmented, size === 'tiny' && styles.tiny, disabled && styles.segOff, className)}
    >
      {options.map((o) => {
        const item = (
          <ToggleGroup.Item
            key={o.value}
            value={o.value}
            className={clsx(styles.segment, o.disabled && styles.segmentOff)}
            aria-label={o.label ? undefined : o.tip}
            aria-disabled={o.disabled || undefined}
          >
            {o.icon}
            {o.label}
          </ToggleGroup.Item>
        );
        return o.tip ? (
          <Tooltip key={o.value} content={o.tip}>
            {item}
          </Tooltip>
        ) : (
          item
        );
      })}
    </ToggleGroup.Root>
  );
}

export interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Visible label; when omitted, pass `aria-label`. */
  label?: ReactNode;
  'aria-label'?: string;
  disabled?: boolean;
}

export function Toggle({ checked, onChange, label, disabled, ...aria }: ToggleProps) {
  const id = useId();
  const control = (
    <Switch.Root
      id={id}
      className={styles.switch}
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      aria-label={aria['aria-label']}
    >
      <Switch.Thumb className={styles.thumb} />
    </Switch.Root>
  );
  if (!label) return control;
  return (
    <label htmlFor={id} className={styles.switchRow}>
      {control}
      <span>{label}</span>
    </label>
  );
}

export const Kbd = ({ children }: { children: ReactNode }) => <kbd className={styles.kbd}>{children}</kbd>;

export interface ChipProps extends HTMLAttributes<HTMLElement> {
  icon?: ReactNode;
  /** Makes the chip a toggle button. */
  pressed?: boolean;
  onClick?: () => void;
  /** Renders a button even without `onClick`, e.g. as a menu trigger. */
  asButton?: boolean;
  disabled?: boolean;
}

/** A small bordered label, or a button when it does something (filters, the model picker). */
export const Chip = forwardRef<HTMLElement, ChipProps>(function Chip(
  { icon, pressed, onClick, asButton, disabled, className, children, ...rest },
  ref,
) {
  if (onClick || asButton)
    return (
      <button
        ref={ref as Ref<HTMLButtonElement>}
        type="button"
        className={clsx(styles.chip, className)}
        aria-pressed={pressed}
        disabled={disabled}
        onClick={onClick}
        {...rest}
      >
        {icon}
        {children}
      </button>
    );
  return (
    <span ref={ref as Ref<HTMLSpanElement>} className={clsx(styles.chip, className)} {...rest}>
      {icon}
      {children}
    </span>
  );
});

export const Pill = ({ tone, dot, children }: { tone?: Tone; dot?: boolean; children: ReactNode }) => (
  <span className={styles.pill} style={toneVar(tone)}>
    {dot ? <span className={styles.dot} aria-hidden="true" /> : null}
    {children}
  </span>
);

export const Count = ({
  value,
  tone,
  soft,
  label,
  size = 'md',
  className,
}: {
  value: number;
  tone?: Tone;
  soft?: boolean;
  label?: string;
  /** `sm` sits on a space row or a rail button. */
  size?: 'md' | 'sm';
  className?: string;
}) =>
  value > 0 ? (
    <span
      className={clsx(styles.count, soft && styles.soft, size === 'sm' && styles.countSm, className)}
      style={toneVar(tone)}
      aria-label={label}
    >
      {value}
    </span>
  ) : null;

export const Label = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span className={clsx(styles.label, className)}>{children}</span>
);

/** Where a setting's value comes from, beside its label: the app's (blue) or this level's own (purple). */
export const OverrideBadge = ({
  level,
  own,
  text,
}: {
  level: 'app' | 'project' | 'space';
  own: boolean;
  /** Says it otherwise ("from the repo"). */
  text?: string;
}) => (
  <span className={clsx(styles.ovr, !own && styles.ovrFrom)}>
    {text ?? (own ? (level === 'app' ? 'app' : `this ${level}`) : `from ${level}`)}
  </span>
);

export interface SelectOption {
  value: string;
  label: string;
  /** A second line under the label. */
  description?: string;
  /** Before the label, like a project's avatar. */
  icon?: ReactNode;
  disabled?: boolean;
  /** Options with the same group show under its name. */
  group?: string;
}

export interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  /** Accessible name. */
  label: string;
  disabled?: boolean;
  className?: string;
  /** For a <label htmlFor>. */
  id?: string;
  /** Shown when no option matches the value. */
  placeholder?: string;
  /**
   * `field`: a bordered control (default). `bare`: text and a chevron only, for a labelled box
   * that draws its own border (New space's fields).
   */
  variant?: 'field' | 'bare';
  /** The list's width; default the trigger's. */
  width?: number;
}

/**
 * A dropdown in Strukt's own menu style: the current choice and a chevron, opening a list with a
 * check on the chosen one. Keyboard: arrows, Enter, type to jump.
 */
export function Select({
  value,
  onChange,
  options,
  label,
  disabled,
  className,
  id,
  placeholder = 'Choose…',
  variant = 'field',
  width,
}: SelectProps) {
  const current = options.find((o) => o.value === value);
  const groups: { name: string | undefined; items: SelectOption[] }[] = [];
  for (const o of options) {
    const last = groups.at(-1);
    if (last && last.name === o.group) last.items.push(o);
    else groups.push({ name: o.group, items: [o] });
  }
  return (
    <RadixMenu.Root>
      <RadixMenu.Trigger asChild disabled={disabled}>
        <button
          type="button"
          id={id}
          aria-label={label}
          className={clsx(styles.select, variant === 'bare' && styles.selectBare, className)}
        >
          {current?.icon ? <span className={styles.selectIcon}>{current.icon}</span> : null}
          <span className={clsx(styles.selectValue, !current && styles.selectPlaceholder)}>
            {current?.label ?? placeholder}
          </span>
          <svg viewBox="0 0 16 16" aria-hidden="true" className={styles.selectChev}>
            <path
              d="M4 6l4 4 4-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </RadixMenu.Trigger>
      <RadixMenu.Portal>
        <RadixMenu.Content
          className={styles.selectMenu}
          align="start"
          sideOffset={6}
          style={width ? { width } : { minWidth: 'var(--radix-dropdown-menu-trigger-width)' }}
        >
          <RadixMenu.RadioGroup value={value} onValueChange={onChange}>
            {groups.map((g, gi) => (
              <div key={gi}>
                {gi > 0 ? <RadixMenu.Separator className={styles.selectSep} /> : null}
                {g.name ? <RadixMenu.Label className={styles.selectGroup}>{g.name}</RadixMenu.Label> : null}
                {g.items.map((o) => (
                  <RadixMenu.RadioItem
                    key={o.value}
                    value={o.value}
                    disabled={o.disabled}
                    className={clsx(styles.selectItem, o.description && styles.selectItemRich)}
                  >
                    {o.icon ? <span className={styles.selectIcon}>{o.icon}</span> : null}
                    <span className={styles.selectText}>
                      <span>{o.label}</span>
                      {o.description ? <small>{o.description}</small> : null}
                    </span>
                    <RadixMenu.ItemIndicator className={styles.selectCheck}>
                      <svg viewBox="0 0 16 16" aria-hidden="true">
                        <path
                          d="M3.5 8.5l3 3 6-7"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.7"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </RadixMenu.ItemIndicator>
                  </RadixMenu.RadioItem>
                ))}
              </div>
            ))}
          </RadixMenu.RadioGroup>
        </RadixMenu.Content>
      </RadixMenu.Portal>
    </RadixMenu.Root>
  );
}
