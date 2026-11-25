import { diagnosticsRun, type DiagnosticsStatus } from '@strukt/shared';
import { describe, expect, it } from 'vitest';
import { formatResult } from './format';
import { main } from './main';

const status = (over: Partial<DiagnosticsStatus> = {}): DiagnosticsStatus => ({
  recording: true,
  since: Date.UTC(2026, 10, 9, 9, 0),
  intervalMs: 60_000,
  paused: null,
  folder: '/data/diagnostics',
  size: { bytes: 2.5 * 1024 * 1024, files: 3, oldestAt: 1, newestAt: 2 },
  samples: 42,
  caps: { maxBytes: 64 * 1024 * 1024, keepDays: 7 },
  overhead: { sampleMs: 3.1, cpuMs: 1.2, cpuShare: 0.002, bytesPerHour: 200_000 },
  findings: { file: '/data/diagnostics/findings.md', updatedAt: null },
  run: diagnosticsRun('/data/diagnostics'),
  ...over,
});

describe('strukt diagnostics', () => {
  it('status says what records, what it costs and how to run the session', () => {
    const text = formatResult('diagnostics.status', status());
    expect(text).toContain('a sample every 60 s');
    expect(text).toContain('42 samples so far');
    expect(text).toContain('2.5 MB in /data/diagnostics/samples (at most 64.0 MB, 7 days)');
    expect(text).toContain('0.002% of one core');
    expect(text).toContain(
      'cd "/data/diagnostics" && claude --model claude-haiku-5-5 "/loop 20m /strukt-diagnostics"',
    );
    expect(text).not.toMatch(/undefined|\{"/);
    expect(formatResult('diagnostics.stop', status({ recording: false, since: null }))).toContain(
      'Not recording. Start with: strukt diagnostics start',
    );
  });

  it('summary and export print their Markdown, and export says how to save the samples', () => {
    expect(formatResult('diagnostics.summary', { summary: {}, markdown: '# Strukt diagnostics\n' })).toBe(
      '# Strukt diagnostics',
    );
    const text = formatResult('diagnostics.export', { markdown: '# x\n', samples: [{}, {}] });
    expect(text).toContain('2 raw samples');
    expect(text).toContain('--json > strukt-diagnostics.json');
  });

  it('prints its commands and how to run the session with no subcommand', async () => {
    let out = '';
    const code = await main(['diagnostics'], {
      version: '0',
      connect: async () => null,
      startDaemon: async () => ({ pid: 1, started: false }),
      out: (t) => void (out += t),
      err: () => {},
      interrupted: () => new Promise(() => {}),
    });
    expect(code).toBe(0);
    for (const cmd of ['status', 'start', 'stop', 'summary', 'export']) expect(out).toContain(cmd);
    expect(out).toContain('/loop 20m /strukt-diagnostics');
    expect(out).toContain('claude-haiku-5-5');
  });
});
