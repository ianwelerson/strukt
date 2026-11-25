/**
 * A project's page (D18.3), opened by clicking the project in the sidebar: Overview, Chat,
 * Dashboards and Connections, with New space and Project settings in its header.
 */
import type { ProjectTab } from '@strukt/shared/browser';
import { Button, PaneSwap, Segmented, Tooltip } from '@strukt/ui-kit';
import { clsx } from 'clsx';
import { Plus, Settings } from 'lucide-react';
import { useEffect } from 'react';
import { useWorkspace } from '../data/workspace';
import { ProjectAvatar } from '../shell/Avatar';
import shell from '../shell/Shell.module.css';
import { useUi } from '../store';
import { ProjectChat } from './ProjectChat';
import { ProjectOverviewTab } from './ProjectOverview';
import { openProjectSettings, PROJECT_POLL_MS, useProjectPage } from './useProject';
import { ProjectConnections, ProjectDashboards } from './slots';
import styles from './Project.module.css';
import { HelpLink } from '../help/Help';
import { CONTENT_ID, TopBar } from '../shell/TopBar';

/** The guide page for each tab: the screen's section, or the guide on dashboards or MCP. */
const TAB_HELP: Record<ProjectTab, { page: string; anchor?: string }> = {
  overview: { page: 'screens', anchor: 'project-page' },
  chat: { page: 'screens', anchor: 'chat' },
  dashboards: { page: 'dashboards' },
  connections: { page: 'mcp' },
};

function TabLabel({ label, count }: { label: string; count?: number }) {
  return (
    <>
      {label}
      {count ? <span className={styles.segn}>{count}</span> : null}
    </>
  );
}

export function ProjectPage({ id, tab }: { id: string; tab: ProjectTab }) {
  const project = useWorkspace((s) => s.projects.find((p) => p.id === id));
  const go = useUi((s) => s.go);
  const openDialog = useUi((s) => s.openDialog);
  const overview = useProjectPage((s) => (s.projectId === id ? s.overview : null));
  const load = useProjectPage((s) => s.load);
  useEffect(() => {
    void load(id);
    const timer = setInterval(() => void load(id), PROJECT_POLL_MS);
    return () => clearInterval(timer);
  }, [id, load]);
  if (!project)
    return (
      <div className={shell.vbody}>
        <p className={styles.mut}>That project is no longer here.</p>
      </div>
    );
  const servers = overview?.integrations.servers.length ?? 0;
  const dashboards = overview?.dashboards.length ?? 0;
  return (
    <section className={styles.page} aria-label={project.name}>
      <TopBar
        lead={<ProjectAvatar project={project} size={24} />}
        title={project.name}
        titleText={`${project.name}, ${project.sub}`}
        sub={project.sub}
        center={
          <Segmented
            kind="tabs"
            label="Project view"
            value={tab}
            onChange={(t) => go({ project: id, tab: t })}
            controls={() => CONTENT_ID}
            options={[
              { value: 'overview', label: 'Overview' },
              { value: 'chat', label: 'Chat' },
              { value: 'dashboards', label: <TabLabel label="Dashboards" count={dashboards} /> },
              { value: 'connections', label: <TabLabel label="Connections" count={servers} /> },
            ]}
          />
        }
        actions={
          <>
            <HelpLink {...TAB_HELP[tab]} />
            <Tooltip content="Project settings">
              <Button
                icon={<Settings size={14} />}
                aria-label="Project settings"
                onClick={() => openProjectSettings(id)}
              >
                <span className={styles.bl}>Project settings</span>
              </Button>
            </Tooltip>
            <Tooltip content={`New space in ${project.name}`}>
              <Button
                variant="primary"
                icon={<Plus size={14} />}
                aria-label="New space"
                onClick={() => openDialog({ kind: 'newSpace', projectId: id })}
              >
                <span className={styles.bl}>New space</span>
              </Button>
            </Tooltip>
          </>
        }
      />
      <PaneSwap id={`${id}:${tab}`} className={clsx(styles.body, tab === 'chat' && styles.bodyChat)}>
        {tab === 'overview' ? (
          <ProjectOverviewTab projectId={id} />
        ) : tab === 'chat' ? (
          <ProjectChat projectId={id} />
        ) : tab === 'dashboards' ? (
          <ProjectDashboards projectId={id} />
        ) : (
          <ProjectConnections projectId={id} />
        )}
      </PaneSwap>
    </section>
  );
}
