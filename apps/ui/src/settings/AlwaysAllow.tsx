import { Button, Label } from '@strukt/ui-kit';
import { useCallback, useEffect, useState } from 'react';
import { ruleLabel } from '../ai/InboxCards';
import v from '../views/Views.module.css';
import c from './Catalog.module.css';
import { Row } from './CatalogForm';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * What runs without asking: the rules saved with an approval card's Always allow (R3-99c), for
 * one project (its AI tab) or Home (`home`, in Settings › AI). Kept on this Mac only, never in
 * the repo. Remove makes that command or tool ask again.
 */
export function AlwaysAllowRows({ projectId, label }: { projectId: string; label: string }) {
  const [rules, setRules] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    void window.strukt
      ?.query<string[]>('inbox.alwaysAllowed', { projectId })
      .then(setRules)
      .catch(() => setRules([]));
  }, [projectId]);
  useEffect(load, [load]);
  async function remove(rule: string) {
    setError(null);
    try {
      await window.strukt!.write('inbox.forgetAlwaysAllowed', { projectId, rule });
      load();
    } catch (e) {
      setError(errorText(e));
    }
  }
  if (!window.strukt) return null;
  return (
    <div className={v.fgroup}>
      <Label>{label}</Label>
      <p className={v.desc}>
        Commands and tools you allowed for good on an approval card. Saved on this Mac, never in the repo.
      </p>
      {rules === null ? null : rules.length === 0 ? (
        <p className={v.desc}>Nothing yet. Choose Always allow on an approval card to add one.</p>
      ) : (
        rules.map((rule) => (
          <Row key={rule} label={<code>{ruleLabel(rule)}</code>}>
            <Button size="sm" aria-label={`Remove ${ruleLabel(rule)}`} onClick={() => void remove(rule)}>
              Remove
            </Button>
          </Row>
        ))
      )}
      {error ? <p className={c.err}>{error}</p> : null}
    </div>
  );
}
