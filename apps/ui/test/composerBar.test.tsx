import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Chip } from '@strukt/ui-kit';
import { Paperclip } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { barFit, ComposerFrame, NOTE_MIN, type ComposerFrameProps } from '../src/ai/ComposerFrame';

const picker: NonNullable<ComposerFrameProps['picker']> = {
  providers: [
    { id: 'claude', label: 'Claude' },
    { id: 'other', label: 'Other agent' },
  ],
  provider: 'claude',
  models: [
    { id: 'opus', label: 'Opus 5.5', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    { id: 'sonnet', label: 'Sonnet 5.5', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  ],
  model: 'opus',
  effort: 'high',
  effortSupported: true,
  onProvider: vi.fn(),
  onModel: vi.fn(),
};

function frame(over: Partial<ComposerFrameProps> = {}) {
  return render(
    <ComposerFrame
      value=""
      onChange={() => {}}
      label="Message Home"
      placeholder="Ask…"
      picker={picker}
      tools={
        <Chip asButton icon={<Paperclip />} onClick={() => {}}>
          Source
        </Chip>
      }
      note="Actions ask before they run"
      context={{ percent: 34 }}
      busy={false}
      canSend
      onSend={() => {}}
      onStop={() => {}}
      {...over}
    />,
  );
}

describe('The composer bar', () => {
  it('keeps the picker, the chips, the note, the ring and Send in one row', () => {
    const { container } = frame();
    const bar = screen.getByTestId('composer-bar');
    const send = screen.getByRole('button', { name: /Send/ });
    const pick = screen.getByRole('button', { name: 'Provider, model and effort' });
    // Send and the picker are children of the same row, never moved to a row of their own.
    expect(send.parentElement).toBe(bar);
    expect(pick.parentElement).toBe(bar);
    expect(within(bar).getByRole('button', { name: 'Source' })).toBeTruthy();
    expect(bar.textContent).toContain('Actions ask before they run');
    expect(bar.textContent).toContain('34%');
    expect(pick.textContent).toBe('Claude Opus 5.5, high');
    expect(container.textContent).not.toContain('undefined');
  });

  it('keeps Stop in the same row while answering', () => {
    frame({ busy: true });
    expect(screen.getByRole('button', { name: 'Stop' }).parentElement).toBe(
      screen.getByTestId('composer-bar'),
    );
  });

  it('leaves the provider out of a compact picker', () => {
    frame({ compact: true });
    expect(screen.getByRole('button', { name: 'Provider, model and effort' }).textContent).toBe(
      'Opus 5.5, high',
    );
  });

  it('marks the provider, model and effort in use in the menu', async () => {
    const { baseElement } = frame();
    await userEvent.click(screen.getByRole('button', { name: 'Provider, model and effort' }));
    await screen.findByRole('menu');
    const checked = screen
      .getAllByRole('menuitemradio')
      .filter((i) => i.getAttribute('aria-checked') === 'true')
      .map((i) => i.textContent);
    expect(checked).toEqual(['Claude', 'Opus 5.5', 'Effort high']);
    for (const name of ['Other agent', 'Sonnet 5.5', 'Effort low', 'Effort medium'])
      expect(screen.getByRole('menuitemradio', { name }).getAttribute('aria-checked')).toBe('false');
    expect(baseElement.textContent).not.toContain('undefined');
  });

  it('marks the model’s default effort when the chat has none set', async () => {
    frame({ picker: { ...picker, effort: null } });
    await userEvent.click(screen.getByRole('button', { name: 'Provider, model and effort' }));
    const item = await screen.findByRole('menuitemradio', { name: 'Effort medium' });
    expect(item.getAttribute('aria-checked')).toBe('true');
  });
});

/** Lays the bar out as if it were `width` wide, with each part a fixed width. */
function layOut(width: number) {
  const widths: Record<string, number> = { picker: 180, note: 0 };
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.testid === 'composer-bar' ? width : 0;
  });
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const w = widths[this.dataset.part ?? ''] ?? 60;
    return { width: w, height: 32, top: 0, left: 0, right: w, bottom: 32, x: 0, y: 0, toJSON: () => ({}) };
  });
  return () => {
    client.mockRestore();
    rect.mockRestore();
  };
}

describe('One row at any width', () => {
  let restore: (() => void) | null = null;
  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('keeps everything in one row when it fits', () => {
    restore = layOut(800);
    frame();
    const bar = screen.getByTestId('composer-bar');
    expect(bar.dataset.picker).toBe('shown');
    expect(
      screen.getByRole('button', { name: 'Provider, model and effort' }).getAttribute('aria-hidden'),
    ).toBeNull();
  });

  it('hides the model and effort picker in a narrow box, and the rest stays in the row', () => {
    // The chips, the ring and Send take 60 each, the picker 180: together more than 300.
    restore = layOut(300);
    frame();
    const bar = screen.getByTestId('composer-bar');
    expect(bar.dataset.picker).toBe('hidden');
    expect(screen.getByRole('button', { name: 'Send' }).parentElement).toBe(bar);
    expect(within(bar).getByRole('button', { name: 'Source' })).toBeTruthy();
    // Still in the bar, out of the row: not reachable by Tab or a screen reader.
    const pick = bar.querySelector('[data-part="picker"]')!;
    expect(pick.getAttribute('aria-hidden')).toBe('true');
    expect(pick.getAttribute('tabindex')).toBe('-1');
  });

  it('says what Send does in a read-only chat', () => {
    frame({ sendLabel: 'Ask', picker: null });
    expect(screen.getByRole('button', { name: 'Ask' }).parentElement).toBe(
      screen.getByTestId('composer-bar'),
    );
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });
});

describe('barFit', () => {
  it('shows the picker only when it fits beside the rest', () => {
    expect(barFit(600, 300, 200, 6).picker).toBe(true);
    expect(barFit(500, 300, 200, 6).picker).toBe(false);
  });

  it('gives the same answer whatever showed before, so nothing flickers', () => {
    for (const width of [400, 505, 506, 507, 900])
      expect(barFit(width, 300, 200, 6)).toEqual(barFit(width, 300, 200, 6));
    expect(barFit(506, 300, 200, 6).picker).toBe(true);
    expect(barFit(505, 300, 200, 6).picker).toBe(false);
  });

  it('hides the note when only a sliver of it would show', () => {
    expect(barFit(1000, 300, 200, 6).note).toBe(true);
    expect(barFit(300 + 6 + 200 + 6 + NOTE_MIN - 1, 300, 200, 6).note).toBe(false);
    // Without the picker the note gets its room back.
    expect(barFit(300 + 6 + NOTE_MIN, 300, 0, 6)).toEqual({ picker: false, note: true });
  });
});
