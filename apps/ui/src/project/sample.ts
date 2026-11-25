/**
 * The mock's project page, for the plain-browser preview (no engine): 30 days of usage, two
 * models, three environments, the default workflow and the project's context.
 */
import {
  SAMPLE_COMPARE_SPEC,
  SAMPLE_ISSUES_SPEC,
  SAMPLE_SERVERS,
  SAMPLE_SPEC,
  SAMPLE_UPTIME_SPEC,
} from './dashboards/sample';
import type { ProjectOverview } from './types';

const DAY = 86_400_000;

/** A steady, repeatable series with quieter weekends, as the mock draws it. */
function series(n: number, seed: number): number[] {
  const out: number[] = [];
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 9301 + 49297) % 233280;
    const weekend = i % 7 === 5 || i % 7 === 6 ? 0.45 : 1;
    out.push(Math.max(0, weekend + (x / 233280 - 0.5) * 1.1 * weekend));
  }
  return out;
}

const dayOf = (at: number) => {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export function sampleOverview(projectId: string, period: 'week' | 'month'): ProjectOverview {
  const main = projectId === 'web';
  const total = (main ? 188 : 24) * (period === 'week' ? 5.6 / 21.3 : 1);
  const n = period === 'week' ? 7 : 30;
  const raw = series(30, projectId.length * 7 + 3).slice(-n);
  const sum = raw.reduce((a, b) => a + b, 0) || 1;
  const now = Date.now();
  const share = { 'claude-opus-5-5': 0.99, 'claude-haiku-5-5': 0.01 };
  const tokens = total * 795_000;
  const days = raw.map((r, i) => {
    const cost = (r / sum) * total;
    return {
      day: dayOf(now - (n - 1 - i) * DAY),
      costUsd: cost,
      tokens: (r / sum) * tokens,
      models: { 'claude-opus-5-5': cost * share['claude-opus-5-5'], 'claude-haiku-5-5': cost * 0.01 },
    };
  });
  const chat = main ? 6.4 * (period === 'week' ? 5.6 / 21.3 : 1) : 0;
  return {
    project: { id: projectId, name: projectId, appPath: `apps/${projectId}`, repoPath: '', remoteUrl: null },
    usage: {
      projectId,
      period,
      since: now - (n - 1) * DAY,
      at: now,
      costUsd: total,
      tokens,
      days,
      byModel: [
        { model: 'claude-opus-5-5', costUsd: total * 0.99, tokens: tokens * 0.97 },
        { model: 'claude-haiku-5-5', costUsd: total * 0.01, tokens: tokens * 0.03 },
      ],
      bySpace: main ? [{ spaceId: 'yearly', costUsd: total - chat, tokens: tokens * 0.96 }] : [],
      chat: { costUsd: chat, tokens: tokens * 0.04 },
    },
    spaces: { open: 2, done: 2 },
    environments: [
      {
        id: 'env_main',
        name: 'Main',
        baseBranch: 'main',
        url: 'harbor.app',
        useForNew: true,
        longLived: false,
        deploy: main
          ? { state: 'ok', label: 'Deployed 12m ago', url: 'https://example.com/deploys/1' }
          : null,
      },
      {
        id: 'env_staging',
        name: 'Staging',
        baseBranch: 'staging',
        url: 'staging.harbor.app',
        useForNew: false,
        longLived: false,
        deploy: main
          ? { state: 'failed', label: 'Failed 1h ago', url: 'https://example.com/deploys/2' }
          : null,
      },
      {
        id: 'env_fixes',
        name: 'Preview fixes',
        baseBranch: 'release/2026-11',
        url: null,
        useForNew: false,
        longLived: true,
        deploy: null,
      },
    ],
    workflow: {
      id: 'ship-draft-pr',
      name: 'Ship as draft PR',
      phases: ['Plan', 'Implement', 'Review', 'Draft PR', 'Verify', 'Wrap up'],
      requirements: ['review', 'checks', 'preview'],
    },
    context: {
      about: 'Marketing site and app shell. Deploys from main.',
      references: [
        { id: 'ref_1', kind: 'site', name: 'harbor.app', src: 'https://harbor.app', role: 'source' },
      ],
      skills: ['new-component', 'review-interface'],
      memory: [{ id: 'hmm_1', text: 'pnpm and turbo. Run checks with --filter. Shared UI in packages/ui.' }],
    },
    integrations: {
      trackers: [{ id: 'linear', name: 'Linear', account: 'Team HBR', state: 'connected' }],
      codeHost: { id: 'github', name: 'GitHub', repo: 'you/harbor', state: 'connected' },
      servers: main ? [{ id: 'docs', name: 'Docs search', status: 'connected', tools: 12, from: 'app' }] : [],
    },
    // The same dashboards the preview's Dashboards tab shows.
    dashboards: [SAMPLE_SPEC, SAMPLE_ISSUES_SPEC, SAMPLE_UPTIME_SPEC, SAMPLE_COMPARE_SPEC].map((d, i) => ({
      id: d.id,
      title: d.title,
      servers: [
        ...new Set(
          Object.values(d.sources).map(
            (src) => SAMPLE_SERVERS.find((x) => x.id === src.server)?.displayName ?? src.server,
          ),
        ),
      ],
      updatedAt: now - (i + 1) * 3_600_000,
    })),
    savedInRepo: null,
  };
}
