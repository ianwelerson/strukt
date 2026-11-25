import * as RadixPopover from '@radix-ui/react-popover';
import { clsx } from 'clsx';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Spinner } from './Surfaces';
import styles from './Combobox.module.css';

export interface ComboboxOption {
  value: string;
  label: ReactNode;
  /** A second line under the label. */
  description?: ReactNode;
  /** An icon or letter before the label. */
  leading?: ReactNode;
  /** A pill or note at the end of the row. */
  trailing?: ReactNode;
  /** Options with the same group sit under one heading, in order. */
  group?: string;
  disabled?: boolean;
}

export interface ComboboxProps {
  /** Names the field and its list for screen readers. */
  label: string;
  /** The text in the field. */
  value: string;
  onValueChange: (text: string) => void;
  /** What the list shows now: the caller filters them by the text. */
  options: ComboboxOption[];
  /** An option was picked: the list closes and the caller fills the field. */
  onSelect: (value: string) => void;
  placeholder?: string;
  /** Before the text, like a search lens. */
  icon?: ReactNode;
  /** Shown with a spinner under the options while more load. */
  loading?: ReactNode;
  /** Shown when nothing matches (and nothing is loading). */
  empty?: ReactNode;
  disabled?: boolean;
  className?: string;
}

/**
 * A text field with a list of matches under it. Type to filter, arrows to move, Enter to pick,
 * Escape to close the list. Picking closes it. The list opens in a layer of its own, so a
 * scrolling dialog never cuts it or its border.
 */
export function Combobox({
  label,
  value,
  onValueChange,
  options,
  onSelect,
  placeholder,
  icon,
  loading,
  empty,
  disabled,
  className,
}: ComboboxProps) {
  const id = useId();
  const listId = `${id}-list`;
  const optionId = (i: number) => `${id}-opt-${i}`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(() => options.findIndex((o) => !o.disabled));
  const anchor = useRef<HTMLDivElement>(null);
  const shown = open && !disabled;

  // The first option that can be picked is active when the list changes (not on every render).
  const keys = options.map((o) => `${o.value}${o.disabled ? '!' : ''}`).join('\n');
  const [seenKeys, setSeenKeys] = useState(keys);
  if (keys !== seenKeys) {
    setSeenKeys(keys);
    setActive(options.findIndex((o) => !o.disabled));
  }

  useEffect(() => {
    if (!shown || active < 0) return;
    document.getElementById(optionId(active))?.scrollIntoView?.({ block: 'nearest' });
    // optionId is derived from the stable id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, shown]);

  const choose = (o: ComboboxOption | undefined) => {
    if (!o || o.disabled) return;
    setOpen(false);
    onSelect(o.value);
  };

  const move = (by: 1 | -1) => {
    if (!options.length) return;
    let i = active;
    for (let n = 0; n < options.length; n++) {
      i = (i + by + options.length) % options.length;
      if (!options[i]!.disabled) return setActive(i);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!shown) return setOpen(true);
      move(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter') {
      if (!shown) return;
      e.preventDefault();
      choose(options[active]);
    } else if (e.key === 'Escape') {
      if (!shown) return;
      // Closes the list only, not the dialog it sits in.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === 'Tab') setOpen(false);
  };

  const groups: { name: string | undefined; items: { o: ComboboxOption; i: number }[] }[] = [];
  options.forEach((o, i) => {
    const last = groups.at(-1);
    if (last && last.name === o.group) last.items.push({ o, i });
    else groups.push({ name: o.group, items: [{ o, i }] });
  });

  return (
    <RadixPopover.Root open={shown} onOpenChange={setOpen}>
      <RadixPopover.Anchor asChild>
        <div ref={anchor} className={clsx(styles.field, className)} data-disabled={disabled || undefined}>
          {icon ? (
            <span className={styles.icon} aria-hidden="true">
              {icon}
            </span>
          ) : null}
          <input
            role="combobox"
            aria-label={label}
            aria-expanded={shown}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={shown && active >= 0 ? optionId(active) : undefined}
            autoComplete="off"
            spellCheck={false}
            value={value}
            placeholder={placeholder}
            disabled={disabled}
            onChange={(e) => {
              onValueChange(e.target.value);
              setOpen(true);
            }}
            onClick={() => setOpen(true)}
            onKeyDown={onKeyDown}
          />
        </div>
      </RadixPopover.Anchor>
      <RadixPopover.Portal>
        <RadixPopover.Content
          className={styles.list}
          align="start"
          sideOffset={6}
          collisionPadding={12}
          // Typing goes on in the field while the list is open.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (anchor.current?.contains(e.target as Node)) e.preventDefault();
          }}
        >
          <div id={listId} role="listbox" aria-label={label} className={styles.scroll}>
            {groups.map((g, gi) => (
              <div key={gi} role="group" aria-label={g.name}>
                {g.name ? (
                  <div className={styles.group} aria-hidden="true">
                    {g.name}
                  </div>
                ) : null}
                {g.items.map(({ o, i }) => (
                  <div
                    key={o.value}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === active}
                    aria-disabled={o.disabled || undefined}
                    data-active={i === active || undefined}
                    className={styles.option}
                    // Keeps focus in the field.
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => !o.disabled && i !== active && setActive(i)}
                    onClick={() => choose(o)}
                  >
                    {o.leading ? <span className={styles.leading}>{o.leading}</span> : null}
                    <span className={styles.text}>
                      <span>{o.label}</span>
                      {o.description ? <small>{o.description}</small> : null}
                    </span>
                    {o.trailing ? <span className={styles.trailing}>{o.trailing}</span> : null}
                  </div>
                ))}
              </div>
            ))}
          </div>
          {loading ? (
            <div className={styles.note} role="status">
              <Spinner /> {loading}
            </div>
          ) : !options.length && empty ? (
            <div className={styles.note} role="status">
              {empty}
            </div>
          ) : null}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}
