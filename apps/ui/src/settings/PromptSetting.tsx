import { promptToSave } from '@strukt/shared/browser';
import { Button, Dialog } from '@strukt/ui-kit';
import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { PromptField } from '../ai/PromptField';
import { Row } from './CatalogForm';

/**
 * A built-in prompt you can change: it starts as the built-in text, saves when you leave it
 * (empty when it matches the built-in, so a better built-in reaches you) and Reset to default
 * brings the built-in back after a confirm.
 */
export function PromptSetting({
  label,
  hint,
  value,
  defaultText,
  onSave,
}: {
  label: string;
  hint: string;
  /** The saved prompt. Empty means the built-in one. */
  value: string;
  defaultText: string;
  onSave: (value: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const custom = value.trim() !== '';
  const shown = custom ? value : defaultText;
  return (
    <Row label={label} hint={hint} stack>
      <PromptField
        key={shown}
        aria-label={label}
        defaultValue={shown}
        note={custom ? 'Markdown. Changed from the default.' : 'Markdown. The default.'}
        actions={
          custom ? (
            <Button size="sm" variant="ghost" icon={<RotateCcw size={14} />} onClick={() => setAsking(true)}>
              Reset to default
            </Button>
          ) : null
        }
        onBlur={(e) => {
          const next = promptToSave(e.target.value, defaultText);
          if (next !== value.trim()) onSave(next);
        }}
      />
      <Dialog
        open={asking}
        onOpenChange={(o) => (o ? undefined : setAsking(false))}
        title={`Reset ${label.toLowerCase()}?`}
        description="Your text is replaced by the built-in prompt. This can't be undone."
        footer={
          <>
            <span style={{ flex: 1 }} />
            <Button onClick={() => setAsking(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                setAsking(false);
                onSave('');
              }}
            >
              Reset to default
            </Button>
          </>
        }
      >
        {null}
      </Dialog>
    </Row>
  );
}
