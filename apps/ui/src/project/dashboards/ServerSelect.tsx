import { Select } from '@strukt/ui-kit';
/**
 * The server a source reads. In a project's dashboard: the servers that reach the project. In
 * an app dashboard: app-wide servers, then each project's own servers grouped by project.
 */
import { groupServers, parseServerKey, sameServer, serverKey, type ServerRef } from './servers';
import type { DashboardServer } from './types';

export function ServerSelect({
  id,
  servers,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  servers: DashboardServer[];
  value: ServerRef | null;
  onChange: (ref: ServerRef) => void;
  /** Shown first while nothing is picked. */
  placeholder?: string;
}) {
  const groups = groupServers(servers, value);
  const known = value ? servers.some((s) => sameServer(s, value)) : true;
  return (
    <Select
      id={id}
      label="Server"
      value={value ? serverKey(value) : ''}
      placeholder={placeholder ?? 'Pick a server'}
      onChange={(v) => {
        const ref = parseServerKey(v);
        if (ref) onChange(ref);
      }}
      options={[
        ...(value && !known ? [{ value: serverKey(value), label: value.server }] : []),
        ...groups.flatMap((g) =>
          g.servers.map((s) => ({
            value: serverKey({ server: s.id, ...(s.project ? { project: s.project } : {}) }),
            label: s.project ? `${s.displayName} (${s.projectName ?? s.project})` : s.displayName,
            ...(g.label !== null ? { group: g.label } : {}),
          })),
        ),
      ]}
    />
  );
}
