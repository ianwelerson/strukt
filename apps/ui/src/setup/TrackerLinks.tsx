import { Select } from '@strukt/ui-kit';
import { useEffect, useState } from 'react';
import { Row } from '../settings/CatalogForm';
import type { IntegrationView } from '../work/types';

interface ProjectRow {
  id: string;
  name: string;
  trackers: { integrationId: string; keyPrefixes: string[]; matchWords: string[] }[];
}

/**
 * Setup's tracker for each project: built in or connected through MCP, so spaces started from
 * an issue link back to it. Teams are picked later on the project's Work items tab.
 */
export function TrackerLinks({ trackers }: { trackers: IntegrationView[] }) {
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connected = trackers.filter((t) => t.kind === 'tracker' && t.state === 'connected');
  const load = () =>
    void window.strukt
      ?.query<ProjectRow[]>('projects.list')
      .then(setProjects)
      .catch(() => setProjects([]));
  useEffect(load, []);
  if (!connected.length || !projects?.length) return null;
  const ids = new Set(connected.map((t) => t.id));
  async function pick(p: ProjectRow, id: string) {
    setError(null);
    // Links to trackers not connected now stay as they are.
    const others = p.trackers.filter((t) => !ids.has(t.integrationId));
    const kept = p.trackers.find((t) => t.integrationId === id);
    try {
      await window.strukt?.write('projects.update', {
        projectId: p.id,
        trackers: id ? [...others, kept ?? { integrationId: id, keyPrefixes: [], matchWords: [] }] : others,
      });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <>
      <p>Pick each project&apos;s tracker. Spaces started from its issues link back to them.</p>
      {projects.map((p) => {
        const current = p.trackers.find((t) => ids.has(t.integrationId))?.integrationId ?? '';
        return (
          <Row key={p.id} label={p.name}>
            <Select
              label={`Tracker for ${p.name}`}
              value={current}
              onChange={(v) => void pick(p, v)}
              options={[
                { value: '', label: 'No tracker' },
                ...connected.map((t) => ({ value: t.id, label: t.displayName })),
              ]}
            />
          </Row>
        );
      })}
      {error ? <p role="alert">{error}</p> : null}
    </>
  );
}
