import { clsx } from 'clsx';
import { forwardRef, useState, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { Segmented } from './Controls';
import styles from './PromptEditor.module.css';

export interface PromptEditorProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'children'> {
  /** Draws the text as it will read (Markdown). Without it the editor has no Preview. */
  renderPreview?: (text: string) => ReactNode;
  /** Actions on the right of the header, like Reset to default. */
  actions?: ReactNode;
  /** A note beside the switch. Defaults to "Markdown". */
  note?: ReactNode;
  /** Shown in Preview when there is no text. */
  emptyPreview?: ReactNode;
}

/**
 * A roomy editor for prompts, instructions and other Markdown: monospace text that grows with
 * what you write (and can be dragged taller), with an Edit and Preview switch above it. It takes
 * a textarea's props, so it works with `value` or `defaultValue` and saves however the caller
 * saves (on change or when you leave the field).
 */
export const PromptEditor = forwardRef<HTMLTextAreaElement, PromptEditorProps>(function PromptEditor(
  { renderPreview, actions, note = 'Markdown', emptyPreview, className, onChange, ...rest },
  ref,
) {
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [typed, setTyped] = useState(String(rest.defaultValue ?? ''));
  const text = rest.value !== undefined ? String(rest.value) : typed;
  const name = rest['aria-label'] ?? 'text';
  return (
    <div className={clsx(styles.editor, className)}>
      <div className={styles.head}>
        {renderPreview ? (
          <Segmented
            label={`Edit or preview ${name}`}
            value={mode}
            onChange={setMode}
            options={[
              { value: 'edit', label: 'Edit' },
              { value: 'preview', label: 'Preview' },
            ]}
            className={styles.switch}
          />
        ) : null}
        {note ? <span className={styles.note}>{note}</span> : null}
        {actions ? <span className={styles.actions}>{actions}</span> : null}
      </div>
      {/* The text stays mounted in Preview, so a field saved when you leave it keeps what you typed. */}
      <textarea
        ref={ref}
        className={styles.text}
        spellCheck={rest.spellCheck ?? true}
        hidden={mode === 'preview'}
        onChange={(e) => {
          setTyped(e.target.value);
          onChange?.(e);
        }}
        {...rest}
      />
      {mode === 'preview' && renderPreview ? (
        <div className={styles.preview} role="region" aria-label={`Preview of ${name}`}>
          {text.trim() ? (
            renderPreview(text)
          ) : (
            <p className={styles.empty}>{emptyPreview ?? rest.placeholder ?? 'Nothing to preview yet.'}</p>
          )}
        </div>
      ) : null}
    </div>
  );
});
