import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { createListenerCounter, newTimings, startReporting, switchStats } from '../src/data/diagnostics';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

const slow = { timeout: 4000 };
let engine: TestEngine | undefined;

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'advanced',
    settingsProject: null,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  await engine?.close();
  engine = undefined;
});

describe('Settings › Advanced › Diagnostics', () => {
  it('turns recording on, says what it holds and offers Export and the session command', async () => {
    engine = startTestEngine();
    render(<App />);
    const group = await screen.findByLabelText('Diagnostics status', {}, slow);
    expect(within(group).getByText('Not recording')).toBeTruthy();
    expect((within(group).getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(group).getByText(/Runs claude-haiku-5-5 every 20m/)).toBeTruthy();

    await userEvent.click(screen.getByRole('switch', { name: 'Record diagnostics' }));
    await waitFor(() => expect(engine!.core.settings.get()['diagnostics.record']).toBe(true));
    expect(screen.getByRole('spinbutton', { name: 'Sample every' })).toBeTruthy();
    expect(screen.getByRole('spinbutton', { name: 'Keep at most' })).toBeTruthy();
    // The rows read the status again when recording starts (or within 15 s).
    await waitFor(
      () =>
        expect(
          within(group).getByText(/Recording since .*, 3.0 MB on this Mac, 60 samples, 0.002% of one core/),
        ).toBeTruthy(),
      { timeout: 16_000 },
    );
    expect((within(group).getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(false);
    expect(document.body.textContent).not.toContain('undefined');
    expect(document.body.textContent).not.toContain('NaN');
  }, 30_000);
});

describe('the window report', () => {
  it('counts switches by kind and keeps only new timings', () => {
    const a = { spaceId: 's1', kind: 'switch' as const, ms: 20 };
    const b = { spaceId: 's2', kind: 'switch' as const, ms: 40 };
    const c = { spaceId: 's1', kind: 'wake' as const, ms: 600 };
    expect(newTimings([a], [a, b, c])).toEqual([b, c]);
    expect(switchStats([a, b, c])).toEqual([
      { kind: 'switch', count: 2, p50: 20, p95: 40, max: 40 },
      { kind: 'wake', count: 1, p50: 600, p95: 600, max: 600 },
    ]);
  });

  it('sends numbers only, each interval, while the engine records, and stops when it no longer does', async () => {
    engine = startTestEngine();
    engine.core.settings.set({ key: 'diagnostics.record', value: true });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    document.body.innerHTML = '<div><p>secret prompt text</p></div>';
    const stop = startReporting(15_000);
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.waitFor(() => expect(engine!.diagnosticsReports).toHaveLength(1));
    const r = engine.diagnosticsReports[0]!;
    expect(r.dom.nodes).toBeGreaterThan(0);
    expect(typeof r.listeners).toBe('number');
    expect(JSON.stringify(r)).not.toContain('secret prompt');
    engine.core.settings.set({ key: 'diagnostics.record', value: false });
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(engine.diagnosticsReports).toHaveLength(1);
    stop();
  });
});

describe('the window listener count (F-003)', () => {
  it('never goes below zero when listeners added before counting are removed', () => {
    const c = createListenerCounter();
    const target = new EventTarget();
    for (let i = 0; i < 1000; i++) c.removed(target, 'click', () => {});
    expect(c.count).toBe(0);
    const seen = () => {};
    c.added(target, 'click', seen);
    // Removed twice, and an unseen one removed: one subtraction only.
    c.removed(target, 'click', seen);
    c.removed(target, 'click', seen);
    c.removed(target, 'click', () => {});
    expect(c.count).toBe(0);
  });

  it('tracks adds and removes as the DOM sees them', () => {
    const c = createListenerCounter();
    const a = new EventTarget();
    const b = new EventTarget();
    const f = () => {};
    const g = { handleEvent() {} };
    c.added(a, 'click', f);
    c.added(a, 'click', f); // the same listener: the DOM keeps one
    c.added(a, 'click', f, true); // capture is another listener
    c.added(a, 'keydown', f);
    c.added(b, 'click', g, { passive: true });
    c.added(b, 'click', null);
    expect(c.count).toBe(4);
    c.removed(a, 'click', f, { capture: true });
    expect(c.count).toBe(3);
    c.removed(a, 'click', f, true); // already gone
    c.removed(b, 'click', g);
    expect(c.count).toBe(2);
    // A listener added `once` is removed by the DOM out of sight: it isn't counted.
    c.added(b, 'load', f, { once: true });
    expect(c.count).toBe(2);
    // Aborting its signal removes it.
    const abort = new AbortController();
    c.added(b, 'resize', f, { signal: abort.signal });
    expect(c.count).toBe(3);
    abort.abort();
    expect(c.count).toBe(2);
  });

  it('reports the live count from the patched window', async () => {
    engine = startTestEngine();
    engine.core.settings.set({ key: 'diagnostics.record', value: true });
    // Added before recording: their removal must not take the count below zero.
    const early = Array.from({ length: 50 }, () => () => {});
    const el = document.createElement('div');
    for (const f of early) el.addEventListener('click', f);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const stop = startReporting(15_000);
    for (const f of early) el.removeEventListener('click', f);
    const later = [() => {}, () => {}, () => {}];
    for (const f of later) el.addEventListener('focus', f);
    el.removeEventListener('focus', later[0]!);
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.waitFor(() => expect(engine!.diagnosticsReports).toHaveLength(1));
    const r = engine.diagnosticsReports[0]!;
    expect(r.listeners).toBeGreaterThanOrEqual(2);
    for (const f of later) el.removeEventListener('focus', f);
    stop();
  });
});
