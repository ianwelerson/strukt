import { Button, Input, Label, NumberField, Segmented, Textarea, Toggle } from '@strukt/ui-kit';
import { DEFAULT_PR_DESCRIPTION_PROMPT } from '@strukt/shared/browser';
import { PromptSetting } from '../settings/PromptSetting';
import { AppWorkflow } from '../settings/workflows/AppWorkflow';
import { useUi } from '../store';
import { useEffect, useState, type ReactNode } from 'react';
import v from '../views/Views.module.css';
import { errorText, write } from './usePr';

type Values = Record<string, unknown>;

const WATCH = [
  { value: 'blocks_merge', label: 'What blocks the merge' },
  { value: 'everything', label: 'Everything' },
  { value: 'nothing', label: 'Nothing' },
] as const;

/** Settings › Pull requests, as in the mock: workflow, requirements, PRs and what you hear about after. */
export function PrSettings() {
  const [values, setValues] = useState<Values | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [browser, setBrowser] = useState<{
    installed: boolean;
    version: string;
    bytes: number | null;
  } | null>(null);
  const dialog = useUi((s) => s.dialog);
  useEffect(() => {
    void window.strukt
      ?.query<Values>('settings.get', {})
      .then(setValues)
      .catch((e: unknown) => setError(errorText(e)));
  }, []);
  useEffect(() => {
    if (dialog) return;
    void window.strukt
      ?.query<{ installed: boolean; version: string; bytes: number | null }>('verify.browser')
      .then(setBrowser)
      .catch(() => {});
  }, [dialog]);
  if (!window.strukt) return <p className={v.desc}>Open Strukt connected to its engine to change these.</p>;
  if (!values) return <p className={v.desc}>{error ?? 'Loading…'}</p>;
  const set = (key: string, value: unknown) => {
    setValues({ ...values, [key]: value });
    void write('settings.setPr', { key, value }).catch((e: unknown) => setError(errorText(e)));
  };
  /** A catalog setting outside the PR list (the local checks' limits). */
  const setCatalog = (key: string, value: unknown) => {
    setValues({ ...values, [key]: value });
    void write('settings.set', { key, value }).catch((e: unknown) => setError(errorText(e)));
  };
  /** Text saved when you leave the field; the engine says what is wrong with it. */
  const text = (key: string, label: string, hint: string, multiline = false) => (
    <Row key={key} label={label} hint={hint}>
      {multiline ? (
        <Textarea
          aria-label={label}
          defaultValue={String(values[key] ?? '')}
          onBlur={(e) => e.target.value !== values[key] && set(key, e.target.value)}
        />
      ) : (
        <Input
          aria-label={label}
          defaultValue={String(values[key] ?? '')}
          onBlur={(e) => e.target.value !== values[key] && set(key, e.target.value)}
        />
      )}
    </Row>
  );
  const toggle = (key: string, label: string, hint?: string) => (
    <Row key={key} label={label} hint={hint}>
      <Toggle checked={values[key] === true} onChange={(on) => set(key, on)} aria-label={label} />
    </Row>
  );
  return (
    <>
      <p className={v.desc}>Marking a PR ready, approving and merging are always yours.</p>
      {error ? <p className={v.mut}>{error}</p> : null}
      <AppWorkflow value={String(values['workflow.default'])} onPick={(x) => set('workflow.default', x)}>
        {toggle(
          'requirements.review',
          'Code review requirement',
          'The newest commit reviewed, nothing left open.',
        )}
        {toggle(
          'ai.explain',
          'Explain what changed and how to try it',
          'A summary and How to test in the PR description.',
        )}
        {toggle('requirements.wrapUpNote', 'Wrap-up note on the ticket', 'Asked before it is posted.')}
      </AppWorkflow>
      <div className={v.fgroup}>
        <Label>PR description</Label>
        <PromptSetting
          label="How the description is written"
          hint="Used when Strukt drafts a PR description. It always has What changed and How to test. Your additions in Prompts › Pull requests still apply."
          value={String(values['prs.descriptionPrompt'] ?? '')}
          defaultText={DEFAULT_PR_DESCRIPTION_PROMPT}
          onSave={(x) => set('prs.descriptionPrompt', x)}
        />
      </div>
      <div className={v.fgroup}>
        <Label>Pull requests</Label>
        {toggle(
          'prs.openDraft',
          'Open a draft PR when done',
          'Asked before it is opened. Marking it ready is always yours.',
        )}
        {toggle('prs.oneCommit', 'Single commit per PR')}
        {toggle('prs.fixConflicts', 'Let the AI resolve conflicts', 'Sent straight to the space.')}
        {toggle('prs.keepUpToDate', 'Rebase PRs when the base moves', 'Sent straight to the space.')}
        <Row label="After the PR is open, tell me about" hint="Only other people's comments count.">
          <Segmented
            label="After the PR is open, tell me about"
            value={String(values['prs.watch'])}
            onChange={(x) => set('prs.watch', x)}
            options={WATCH}
          />
        </Row>
        {toggle('prs.evidence', 'Evidence on every PR', 'Screenshots and recordings in the description.')}
        <Row label="Wait for CI up to" hint="Minutes, then it says CI is slow and keeps checking.">
          <NumberField
            label="Minutes to wait for CI"
            value={Number(values['prs.ciWaitMinutes'])}
            min={1}
            max={120}
            unit="min"
            onChange={(n) => set('prs.ciWaitMinutes', n)}
          />
        </Row>
      </div>
      <div className={v.fgroup}>
        <Label>Local checks</Label>
        <Row
          label="Stop a check after"
          hint="Minutes per command, with everything it started. Projects can set their own."
        >
          <NumberField
            label="Minutes before a check is stopped"
            value={Number(values['checks.timeoutMinutes'] ?? 30)}
            min={1}
            max={240}
            unit="min"
            onChange={(n) => setCatalog('checks.timeoutMinutes', n)}
          />
        </Row>
        <Row label="Stop a check that prints nothing for" hint="Minutes without output.">
          <NumberField
            label="Minutes without output before a check is stopped"
            value={Number(values['checks.quietMinutes'] ?? 5)}
            min={1}
            max={60}
            unit="min"
            onChange={(n) => setCatalog('checks.quietMinutes', n)}
          />
        </Row>
      </div>
      <div className={v.fgroup}>
        <Label>Previews and visual checks</Label>
        {toggle('verify.preview', 'Preview check', "On the commit's preview, at each screen size.")}
        {text(
          'verify.sizes',
          'Screen sizes',
          'Empty uses the design reference’s, else 375×812, 820×1180, 1280×800.',
        )}
        <Row label="Allowed difference" hint="Percent of pixels that may differ from the reference.">
          <NumberField
            label="Allowed difference"
            value={Number(values['verify.tolerance'])}
            min={0}
            max={100}
            step={0.1}
            unit="%"
            onChange={(n) => set('verify.tolerance', n)}
          />
        </Row>
        {text('verify.paths', 'Pages to check', 'Paths on the site, like /, /pricing.')}
        {text('verify.nonUiFiles', 'Files that are not UI', 'Changes only here skip visual checks.')}
        {text('verify.waitFor', 'Wait for', 'Selector or text that means the page is ready.')}
        {text(
          'verify.flow',
          'Show it in action',
          'One step per line (click, hover, type, press, scroll, wait). Recorded as a GIF and a video.',
          true,
        )}
        {text(
          'verify.commitHeader',
          'Commit header',
          'A header previews send with their commit, like x-commit-sha.',
        )}
        {text(
          'verify.testEmail',
          'Email for test sign-ups',
          'Typed into forms during checks. Use an obvious test address.',
        )}
        {text(
          'verify.realDataRequests',
          'Calls that write real data',
          'One per line, like POST /api/billing/*. Faked during checks, never sent.',
          true,
        )}
        <Row
          label="Checks browser"
          hint={
            browser?.installed
              ? `Chromium ${browser.version}${browser.bytes ? `, ${Math.round(browser.bytes / 1e6)} MB` : ''}. Strukt's own, never your browser.`
              : "Strukt's own headless Chromium, about 100 MB. Never your own browser."
          }
        >
          {browser?.installed ? (
            <span className={v.mut}>Installed</span>
          ) : (
            <Button size="sm" onClick={() => useUi.getState().openDialog({ kind: 'installBrowser' })}>
              Install
            </Button>
          )}
        </Row>
      </div>
    </>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string | undefined; children: ReactNode }) {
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
