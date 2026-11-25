import { Button, Input, Label, OverrideBadge } from '@strukt/ui-kit';
import { useCallback, useEffect, useState } from 'react';
import { refreshEditorFrames } from '../editor/EditorFrames';
import v from '../views/Views.module.css';
import c from './Catalog.module.css';
import { Row } from './CatalogForm';

interface LayeredSetting {
  key: string;
  value: unknown;
  source: 'app' | 'project' | 'space';
  app?: unknown;
  project?: unknown;
  space?: unknown;
  removedAt?: 'project' | 'space';
}

type Level = { scope: 'project'; id: string } | { scope: 'space'; id: string };

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));
const shown = (x: unknown) => (x === undefined ? 'removed' : JSON.stringify(x));

/** Parses what you typed as a JSON value; plain words count as text. */
function valueOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * A project's or space's own editor settings (ADR 0012), each with where it comes from and the
 * ways to move it up or drop it. Changes refresh the open editors.
 */
export function EditorLayerRows({ level }: { level: Level }) {
  const [rows, setRows] = useState<LayeredSetting[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const input = level.scope === 'project' ? { projectId: level.id } : { spaceId: level.id };
  const ask = JSON.stringify(input);
  const load = useCallback(
    () =>
      window.strukt
        ?.query<LayeredSetting[]>('editor.layers', JSON.parse(ask))
        .then(setRows)
        .catch((e: unknown) => setError(errorText(e))),
    [ask],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const run = async (path: 'editor.setLayer' | 'editor.promote', body: unknown) => {
    setError(null);
    try {
      await window.strukt!.write(path, body);
      await refreshEditorFrames();
    } catch (e) {
      setError(errorText(e));
    }
    await load();
  };
  if (!rows) return <p className={v.desc}>{error ?? 'Loading…'}</p>;
  const own = rows.filter((r) => r.source === level.scope);
  const inherited = rows.filter((r) => r.source !== level.scope && !r.removedAt);
  const up = level.scope === 'space' ? "project's" : "app's";
  return (
    <>
      <div className={v.fgroup}>
        <Label>Editor settings for this {level.scope}</Label>
        {own.length ? (
          own.map((r) => (
            <Row
              key={r.key}
              label={<code>{r.key}</code>}
              badge={<OverrideBadge level={level.scope} own />}
              hint={
                <>
                  {r.removedAt ? 'Removed here' : shown(r.value)}
                  {level.scope === 'space' && r.project !== undefined ? `, project: ${shown(r.project)}` : ''}
                  {r.app !== undefined ? `, app: ${shown(r.app)}` : ''}
                  <span className={c.acts}>
                    <button
                      type="button"
                      className={c.lnk}
                      onClick={() => void run('editor.setLayer', { key: r.key, level })}
                    >
                      Use the {up}
                    </button>
                    {level.scope === 'space' && !r.removedAt ? (
                      <button
                        type="button"
                        className={c.lnk}
                        onClick={() => void run('editor.promote', { key: r.key, from: level, to: 'project' })}
                      >
                        Make it the project&apos;s
                      </button>
                    ) : null}
                    {!r.removedAt ? (
                      <button
                        type="button"
                        className={c.lnk}
                        onClick={() => void run('editor.promote', { key: r.key, from: level, to: 'app' })}
                      >
                        Make it the app&apos;s
                      </button>
                    ) : null}
                  </span>
                </>
              }
            >
              {null}
            </Row>
          ))
        ) : (
          <p className={v.mut}>
            {level.scope === 'space'
              ? "Nothing of its own: changes you make in this space's editor settings stay here until you move them up."
              : "Nothing of its own: every space of this project uses the app's editor settings."}
          </p>
        )}
        <div className={c.bar}>
          <Input
            className={c.mono}
            aria-label="Editor setting"
            placeholder="editor.tabSize"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <Input
            className={c.mono}
            aria-label="Value"
            placeholder="4"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <Button
            size="sm"
            disabled={!key.trim() || !value.trim()}
            onClick={() =>
              void run('editor.setLayer', { key: key.trim(), value: valueOf(value.trim()), level }).then(
                () => {
                  setKey('');
                  setValue('');
                },
              )
            }
          >
            Set for this {level.scope}
          </Button>
        </div>
        {error ? <p className={c.err}>{error}</p> : null}
      </div>
      {inherited.length ? (
        <p className={v.mut}>
          {inherited.length} more from {level.scope === 'space' ? 'the project and the app' : 'the app'}.
        </p>
      ) : null}
    </>
  );
}
