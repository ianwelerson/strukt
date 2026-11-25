import { DEFAULT_REVIEW_PROMPT } from '@strukt/shared/browser';
import { Label, Segmented, Toggle } from '@strukt/ui-kit';
import { ModelPicker, type PickerModel } from '../ai/ModelPicker';
import { useEffect, useState, type ReactNode } from 'react';
import v from '../views/Views.module.css';
import { PromptSetting } from '../settings/PromptSetting';
import type { HostSync, ReviewList } from './types';
import { errorText, read, write } from './useCodeReview';

type Values = Record<string, unknown>;

/** Settings › Code Review, as in the mock: sync per code host, pre-review, model, tests. */
export function ReviewSettings() {
  const [values, setValues] = useState<Values | null>(null);
  const [hosts, setHosts] = useState<HostSync[]>([]);
  const [models, setModels] = useState<PickerModel[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void read<Values>('settings.get', {})
      .then(setValues)
      .catch((e: unknown) => setError(errorText(e)));
    void read<ReviewList>('codeReview.list', {})
      .then((l) => setHosts(l?.hosts ?? []))
      .catch(() => {});
    void read<{ models: PickerModel[] }>('ai.models', {})
      .then((m) => setModels(m?.models ?? []))
      .catch(() => {});
  }, []);
  if (!window.strukt) return <p className={v.desc}>Open Strukt connected to its engine to change these.</p>;
  if (!values) return <p className={v.desc}>{error ?? 'Loading…'}</p>;
  const set = (key: string, value: unknown) => {
    setValues({ ...values, [key]: value });
    void write('settings.setReview', { key, value }).catch((e: unknown) => setError(errorText(e)));
  };
  const off = (values['review.syncOff'] as string[] | undefined) ?? [];
  return (
    <>
      <p className={v.desc}>Approving and posting a review are always yours, after a confirm.</p>
      {error ? <p className={v.mut}>{error}</p> : null}
      <div className={v.fgroup}>
        <Label>Code Review</Label>
        <Row label="Sync PRs waiting for my review" hint="Strukt looks every 4 minutes.">
          <Toggle
            checked={values['review.sync'] === true}
            onChange={(on) => set('review.sync', on)}
            aria-label="Sync PRs waiting for my review"
          />
        </Row>
        {hosts.map((h) => (
          <Row key={h.provider} label={h.displayName} hint="Per code host.">
            <Toggle
              checked={!off.includes(h.provider)}
              disabled={values['review.sync'] !== true}
              onChange={(on) =>
                set('review.syncOff', on ? off.filter((x) => x !== h.provider) : [...off, h.provider])
              }
              aria-label={`Sync ${h.displayName}`}
            />
          </Row>
        ))}
        <Row
          label="Pre-review automatically"
          hint="A short first opinion with a notification. One runs at a time, and only when memory allows."
        >
          <Toggle
            checked={values['review.preReview'] === true}
            onChange={(on) => set('review.preReview', on)}
            aria-label="Pre-review automatically"
          />
        </Row>
        <Row
          label="Review model"
          hint={values['review.model'] ? 'Set for reviews.' : 'From the app: the model in Settings › AI.'}
        >
          <ModelPicker
            providers={[]}
            provider=""
            models={[{ id: '', label: "The app's model", efforts: models[0]?.efforts ?? [] }, ...models]}
            model={String(values['review.model'] || '')}
            effort={
              values['review.effort'] && values['review.effort'] !== 'default'
                ? String(values['review.effort'])
                : null
            }
            effortSupported
            onProvider={() => {}}
            onModel={(model, effort) => {
              const next = { ...values, 'review.model': model, 'review.effort': effort ?? 'default' };
              setValues(next);
              void Promise.all([
                write('settings.setReview', { key: 'review.model', value: model }),
                write('settings.setReview', { key: 'review.effort', value: effort ?? 'default' }),
              ]).catch((e: unknown) => setError(errorText(e)));
            }}
          />
        </Row>
        <Row label="Run tests in review checkouts" hint="Only when you allow it per PR.">
          <Segmented
            label="Run tests in review checkouts"
            value={String(values['review.runTests'])}
            onChange={(x) => set('review.runTests', x)}
            options={[
              { value: 'ask', label: 'Ask each time' },
              { value: 'never', label: 'Never' },
            ]}
          />
        </Row>
        <Row label="Checkout location" hint="Each PR gets its own detached worktree, removed when it closes.">
          <span className={v.mut}>{String(values['review.checkoutRoot'] || "In Strukt's data folder")}</span>
        </Row>
      </div>
      <div className={v.fgroup}>
        <Label>Review prompt</Label>
        <PromptSetting
          label="What a review looks for"
          hint="Used by Review with AI and the review requirement in spaces. Staying read-only and the report's format are always built in. Your additions in Prompts › Review brief still apply."
          value={String(values['review.prompt'] ?? '')}
          defaultText={DEFAULT_REVIEW_PROMPT}
          onSave={(x) => set('review.prompt', x)}
        />
      </div>
    </>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className={v.frow}>
      <div className={v.fl}>
        <b>{label}</b>
        {hint ? <small>{hint}</small> : null}
      </div>
      {children}
    </div>
  );
}
