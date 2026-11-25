import * as RadixContext from '@radix-ui/react-context-menu';
import * as RadixDialog from '@radix-ui/react-dialog';
import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import * as RadixTabs from '@radix-ui/react-tabs';
import { clsx } from 'clsx';
import { X } from 'lucide-react';
import {
  forwardRef,
  useId,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { IconButton } from './Button';
import styles from './Surfaces.module.css';

export const Card = ({ className, ...rest }: HTMLAttributes<HTMLDivElement>) => (
  <div className={clsx(styles.card, className)} {...rest} />
);

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...rest },
  ref,
) {
  return <input ref={ref} className={clsx(styles.input, className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...rest }, ref) {
    return <textarea ref={ref} className={clsx(styles.textarea, className)} {...rest} />;
  },
);

export interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  /** Receives the generated id and the ids of hint and error, for aria-describedby. */
  children: (ids: { id: string; describedBy?: string; invalid: boolean }) => ReactNode;
}

/** A labelled form field that wires up the label, hint and error for screen readers. */
export function Field({ label, hint, error, children }: FieldProps) {
  const id = useId();
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.fieldLabel}>
        {label}
      </label>
      {children({ id, describedBy, invalid: Boolean(error) })}
      {hint ? (
        <span id={`${id}-hint`} className={styles.hint}>
          {hint}
        </span>
      ) : null}
      {error ? (
        <span id={`${id}-error`} className={styles.error} role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  width?: number;
  /** No header or padding: the content draws its own frame (the switcher). The title stays for screen readers. */
  bare?: boolean;
  /**
   * An X in the head's corner that closes it, with this label ("Close"). For dialogs that show
   * something, not ones that ask: those close with their own Cancel.
   */
  closeLabel?: string;
}

/** A modal dialog: focus is trapped, Escape closes it, focus returns to the trigger. */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  width,
  bare = false,
  closeLabel,
}: DialogProps) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className={styles.overlay} />
        <RadixDialog.Content
          className={clsx(styles.dialog, bare && styles.bare)}
          style={width ? { width } : undefined}
          // A dialog that shows something opens on its content, not on its first button.
          {...(closeLabel
            ? {
                tabIndex: -1,
                onOpenAutoFocus: (e: Event) => {
                  e.preventDefault();
                  (e.currentTarget as HTMLElement | null)?.focus();
                },
              }
            : {})}
          {...(description ? {} : { 'aria-describedby': undefined })}
        >
          {bare ? (
            <>
              <RadixDialog.Title className={styles.srOnly}>{title}</RadixDialog.Title>
              {children}
            </>
          ) : (
            <DialogFrame
              title={title}
              description={description}
              footer={footer}
              {...(closeLabel ? { close: { label: closeLabel, onClose: () => onOpenChange(false) } } : {})}
            >
              {children}
            </DialogFrame>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

function DialogFrame({
  title,
  description,
  children,
  footer,
  close,
}: Pick<DialogProps, 'title' | 'description' | 'children' | 'footer'> & {
  close?: { label: string; onClose: () => void };
}) {
  return (
    <>
      <div className={clsx(styles.dialogHead, close && styles.dialogHeadClose)}>
        <RadixDialog.Title className={styles.dialogTitle}>{title}</RadixDialog.Title>
        {description ? (
          <RadixDialog.Description className={styles.dialogDesc}>{description}</RadixDialog.Description>
        ) : null}
      </div>
      {children ? <div className={styles.dialogBody}>{children}</div> : null}
      {footer ? <div className={styles.dialogFoot}>{footer}</div> : null}
      {/* Last in the tab order, so opening the dialog focuses its content, not the X. */}
      {close ? (
        <IconButton
          className={styles.dialogClose}
          label={close.label}
          icon={<X size={16} />}
          onClick={close.onClose}
        />
      ) : null}
    </>
  );
}

export interface MenuItem {
  label: ReactNode;
  icon?: ReactNode;
  shortcut?: string;
  /** A second line under the label (rich menus such as the chapter list). */
  description?: ReactNode;
  /** Shown at the end of the row, e.g. a pill or a chevron. */
  trailing?: ReactNode;
  /**
   * Marks the item that is in use now. When given (true or false) the item is a choice: it reads
   * as checked or not to assistive tech, and a plain item shows a check when it is the one in use.
   */
  current?: boolean;
  onSelect?: () => void;
  disabled?: boolean;
  separatorBefore?: boolean;
}

export interface MenuProps {
  trigger: ReactElement;
  items: MenuItem[];
  align?: 'start' | 'end';
  /** A small uppercase heading at the top of the menu. */
  heading?: string;
  /** Width in px; rich menus are wider and rounder, like a popover. */
  width?: number;
}

/** The menus' item and separator: a dropdown's or a context menu's, which take the same props. */
interface MenuParts {
  Item: typeof RadixMenu.Item | typeof RadixContext.Item;
  Separator: typeof RadixMenu.Separator | typeof RadixContext.Separator;
}

/** The rows of a menu, the same in a dropdown and a context menu. */
function menuRows(items: MenuItem[], { Item, Separator }: MenuParts) {
  return items.map((item, i) => (
    <div key={i}>
      {item.separatorBefore ? <Separator className={styles.menuSep} /> : null}
      <Item
        className={clsx(
          styles.menuItem,
          item.description !== undefined && styles.menuItemRich,
          item.description !== undefined && !item.icon && styles.noLead,
        )}
        disabled={item.disabled}
        onSelect={item.onSelect}
        data-current={item.current || undefined}
        {...(item.current !== undefined ? { role: 'menuitemradio', 'aria-checked': item.current } : {})}
      >
        {item.description !== undefined ? (
          <>
            {item.icon ? <span className={styles.menuLead}>{item.icon}</span> : null}
            <span className={styles.menuText}>
              <b>{item.label}</b>
              <small>{item.description}</small>
            </span>
          </>
        ) : (
          <>
            {item.icon}
            <span className={styles.menuLabel}>{item.label}</span>
          </>
        )}
        {item.shortcut ? <span className={styles.menuKey}>{item.shortcut}</span> : null}
        {item.trailing ? <span className={styles.menuTrail}>{item.trailing}</span> : null}
        {item.current !== undefined && item.description === undefined ? (
          <span className={styles.menuCheck} aria-hidden="true">
            {item.current ? (
              <svg viewBox="0 0 16 16">
                <path
                  d="M3.5 8.5l3 3 6-7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            ) : null}
          </span>
        ) : null}
      </Item>
    </div>
  ));
}

export function Menu({ trigger, items, align = 'start', heading, width }: MenuProps) {
  const rich = items.some((i) => i.description);
  return (
    <RadixMenu.Root>
      <RadixMenu.Trigger asChild>{trigger}</RadixMenu.Trigger>
      <RadixMenu.Portal>
        <RadixMenu.Content
          className={clsx(styles.menu, rich && styles.menuRich)}
          style={width ? { width } : undefined}
          align={align}
          sideOffset={6}
        >
          {heading ? <RadixMenu.Label className={styles.menuHeading}>{heading}</RadixMenu.Label> : null}
          {menuRows(items, { Item: RadixMenu.Item, Separator: RadixMenu.Separator })}
        </RadixMenu.Content>
      </RadixMenu.Portal>
    </RadixMenu.Root>
  );
}

export interface ContextMenuProps {
  /** The element you right-click (or Control-click). It keeps its own click. */
  children: ReactElement;
  items: MenuItem[];
  /** A small uppercase heading at the top of the menu. */
  heading?: string;
  /** Width in px. */
  width?: number;
}

/**
 * The menu a right-click opens, with the same rows, sizes and gaps as {@link Menu}. With no
 * items the system's menu shows as usual. Other props (a tooltip's, when it wraps this) go to the
 * element.
 */
export function ContextMenu({
  children,
  items,
  heading,
  width,
  ...rest
}: ContextMenuProps & Omit<HTMLAttributes<HTMLElement>, 'children'>) {
  const rich = items.some((i) => i.description);
  return (
    <RadixContext.Root modal={false}>
      <RadixContext.Trigger asChild disabled={!items.length} {...rest}>
        {children}
      </RadixContext.Trigger>
      {items.length ? (
        <RadixContext.Portal>
          <RadixContext.Content
            className={clsx(styles.menu, styles.contextMenu, rich && styles.menuRich)}
            style={width ? { width } : undefined}
          >
            {heading ? (
              <RadixContext.Label className={styles.menuHeading}>{heading}</RadixContext.Label>
            ) : null}
            {menuRows(items, { Item: RadixContext.Item, Separator: RadixContext.Separator })}
          </RadixContext.Content>
        </RadixContext.Portal>
      ) : null}
    </RadixContext.Root>
  );
}

export interface TabsProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  tabs: readonly { value: T; label: ReactNode; content?: ReactNode }[];
  label: string;
}

export function Tabs<T extends string>({ value, onChange, tabs, label }: TabsProps<T>) {
  return (
    <RadixTabs.Root value={value} onValueChange={(v) => onChange(v as T)}>
      <RadixTabs.List className={styles.tabList} aria-label={label}>
        {tabs.map((t) => (
          <RadixTabs.Trigger key={t.value} value={t.value} className={styles.tab}>
            {t.label}
          </RadixTabs.Trigger>
        ))}
      </RadixTabs.List>
      {tabs.map((t) =>
        t.content ? (
          <RadixTabs.Content key={t.value} value={t.value} className={styles.paneSwap}>
            {t.content}
          </RadixTabs.Content>
        ) : null,
      )}
    </RadixTabs.Root>
  );
}

export interface PaneSwapProps extends HTMLAttributes<HTMLDivElement> {
  /** What the pane shows (a topic, a section, a tab). A new id fades the new content in. */
  id: string;
}

/**
 * A pane whose content changes as a whole, like a Help topic or a Settings section. When `id`
 * changes, the new content fades and rises in instead of jumping. Reduce motion turns it off.
 */
export function PaneSwap({ id, className, children, ...rest }: PaneSwapProps) {
  return (
    <div key={id} data-pane={id} className={clsx(styles.paneSwap, className)} {...rest}>
      {children}
    </div>
  );
}

/** A small busy indicator (the mock's `.spin`). Decorative: pair it with text. */
export const Spinner = ({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) => (
  <span className={clsx(styles.spinner, className)} aria-hidden="true" {...rest} />
);

export interface SkeletonProps {
  /** Lines of placeholder text. Default 1. */
  lines?: number;
  /** Width of the last line, as CSS (`60%`). Default 60%. */
  last?: string;
  /** Read by screen readers while it shows ("Loading skills"). */
  label: string;
  className?: string;
}

/**
 * Grey bars where content is about to load. It keeps the space the content will take, so the
 * view doesn't jump. A live status: screen readers hear `label` once.
 */
export function Skeleton({ lines = 1, last = '60%', label, className }: SkeletonProps) {
  return (
    <div className={clsx(styles.skeleton, className)} role="status" aria-label={label} aria-busy="true">
      {Array.from({ length: lines }, (_, i) => (
        <span
          key={i}
          className={styles.skeletonLine}
          style={i === lines - 1 && lines > 1 ? { width: last } : undefined}
        />
      ))}
    </div>
  );
}

/**
 * A notice floating at the top center of its positioned parent, like the editor's "Waking
 * language servers…" (the mock's `.wake`). It is a live status, so screen readers announce it.
 */
export function FloatingNotice({
  busy = false,
  children,
  className,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { busy?: boolean }) {
  return (
    <div role="status" className={clsx(styles.floatingNotice, className)} {...rest}>
      {busy ? <Spinner /> : null}
      {children}
    </div>
  );
}
