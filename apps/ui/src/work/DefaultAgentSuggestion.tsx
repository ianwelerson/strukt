/**
 * The default agent follows your setup (ADR 0034, amended): Claude when it's connected. With no
 * Claude, Strukt suggests the connected agent that fits best and asks. Your answer is kept as
 * the `ai.provider` setting. Shown in Settings › Connections and in Setup's AI step. It shows
 * nothing while Claude is connected or no other agent is on.
 */
import { CLAUDE_AGENT, defaultAgentFor, type AgentOption } from '@strukt/shared/browser';
import { Button } from '@strukt/ui-kit';
import { useEffect, useState } from 'react';
import { useWorkspace } from '../data/workspace';
import { useUi } from '../store';
import type { ExperimentalState } from './types';
import w from './Work.module.css';

const live = () => Boolean(window.strukt) && useWorkspace.getState().source === 'engine';

/** The agents you could use now: Claude, and each experimental agent that is on. */
export function agentOptions(
  claudeConnected: boolean,
  experimental: ExperimentalState | null,
): AgentOption[] {
  return [
    {
      id: CLAUDE_AGENT,
      displayName: 'Claude',
      connected: claudeConnected,
      experimental: false,
      places: null,
    },
    ...(experimental?.integrations ?? [])
      .filter((i) => i.kind === 'agent')
      .map((i) => ({
        id: i.id,
        displayName: i.displayName,
        connected: experimental?.enabled === true && i.on,
        experimental: true,
        places: i.places,
      })),
  ];
}

export function DefaultAgentSuggestion({
  claudeConnected,
  inSetup = false,
}: {
  claudeConnected: boolean;
  /** In Setup's AI step, where Claude is set up right above. */
  inSetup?: boolean;
}) {
  const [experimental, setExperimental] = useState<ExperimentalState | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (claudeConnected || !live()) return;
    let on = true;
    const api = window.strukt!;
    void Promise.all([
      api.query<ExperimentalState>('integrations.experimental'),
      api.query<Record<string, unknown>>('settings.get', {}),
    ])
      .then(([state, settings]) => {
        if (!on) return;
        setExperimental(state);
        setChosen(typeof settings['ai.provider'] === 'string' ? settings['ai.provider'] : null);
      })
      .catch(() => {});
    return () => {
      on = false;
    };
  }, [claudeConnected]);
  if (claudeConnected) return null;
  const answer = defaultAgentFor(agentOptions(claudeConnected, experimental), chosen);
  if (answer.kind !== 'ask') return null;
  const s = answer.suggestion;
  const use = async () => {
    setBusy(true);
    setError(null);
    try {
      await window.strukt!.write('settings.set', { key: 'ai.provider', value: s.id });
      setChosen(s.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={w.icard} aria-label="Default agent">
      <div className={w.t1}>
        <div>
          <b>Use {s.displayName} as your default agent?</b>
          <small>
            Claude isn’t connected. {s.displayName} fits best of the agents you turned on. Strukt keeps your
            answer in Settings › AI.
          </small>
        </div>
      </div>
      <div className={w.row}>
        <Button size="sm" variant="primary" loading={busy} onClick={() => void use()}>
          Use {s.displayName}
        </Button>
        {inSetup ? null : (
          <Button size="sm" onClick={() => useUi.getState().openDialog({ kind: 'setup', step: 'ai' })}>
            Set up Claude
          </Button>
        )}
      </div>
      {error ? (
        <p className={w.stateErr} role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
