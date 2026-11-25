import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  Button,
  Count,
  Meter,
  Popover,
  SlotPips,
  Skeleton,
  Dialog,
  Field,
  FloatingNotice,
  IconButton,
  InfoTip,
  Input,
  Menu,
  ContextMenu,
  Meta,
  Segmented,
  NumberField,
  PromptEditor,
  Tabs,
  Toggle,
  Wizard,
  WizardFooter,
} from '../src';

describe('Button', () => {
  it('clicks, and blocks clicks while loading', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>Create space</Button>);
    await userEvent.click(screen.getByRole('button', { name: 'Create space' }));
    expect(onClick).toHaveBeenCalledOnce();
    rerender(
      <Button onClick={onClick} loading>
        Create space
      </Button>,
    );
    const btn = screen.getByRole('button', { name: 'Create space' });
    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });

  it('gives icon buttons an accessible name', () => {
    render(<IconButton label="Toggle sidebar" icon={<svg />} pressed />);
    const btn = screen.getByRole('button', { name: 'Toggle sidebar' });
    expect(btn.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('Segmented', () => {
  it('selects with the keyboard', async () => {
    function Demo() {
      const [mode, setMode] = useState<'editor' | 'ai'>('editor');
      return (
        <>
          <Segmented
            label="Mode"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'editor', label: 'Editor' },
              { value: 'ai', label: 'AI' },
            ]}
          />
          <output>{mode}</output>
        </>
      );
    }
    render(<Demo />);
    const group = screen.getByRole('radiogroup', { name: 'Mode' });
    expect(group).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'AI' }));
    expect(screen.getByText('ai', { selector: 'output' })).toBeTruthy();
  });

  it('names icon-only options by their tip and keeps them checkable', async () => {
    const onChange = vi.fn();
    render(
      <Segmented
        size="tiny"
        label="Group spaces"
        value="project"
        onChange={onChange}
        options={[
          { value: 'project', icon: <svg />, tip: 'Group by project' },
          { value: 'state', icon: <svg />, tip: 'Group by state' },
        ]}
      />,
    );
    expect(screen.getByRole('radio', { name: 'Group by project' }).getAttribute('aria-checked')).toBe('true');
    await userEvent.click(screen.getByRole('radio', { name: 'Group by state' }));
    expect(onChange).toHaveBeenCalledWith('state');
  });

  it('shows a disabled option that cannot be chosen', async () => {
    const onChange = vi.fn();
    render(
      <Segmented
        label="Main view"
        value="ai"
        onChange={onChange}
        options={[
          { value: 'editor', label: 'Editor', disabled: true, tip: 'Editor off for this project' },
          { value: 'ai', label: 'AI' },
        ]}
      />,
    );
    const editor = screen.getByRole('radio', { name: 'Editor' });
    expect(editor.getAttribute('aria-disabled')).toBe('true');
    await userEvent.click(editor);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'AI' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('InfoTip', () => {
  it('is a named button that shows its text on focus', async () => {
    render(<InfoTip label="About Where" content="Globally keeps it for every project." />);
    const button = screen.getByRole('button', { name: 'About Where' });
    await userEvent.tab();
    expect(document.activeElement).toBe(button);
    expect((await screen.findAllByText('Globally keeps it for every project.')).length).toBeGreaterThan(0);
  });
});

describe('Meta', () => {
  it('lays out each fact in its own element and leaves out empty ones', () => {
    const { container } = render(
      <Meta>
        web
        {null}
        {''}
        {false}
        <b>main</b>
      </Meta>,
    );
    const items = [...container.firstElementChild!.children].map((c) => c.textContent);
    expect(items).toEqual(['web', 'main']);
    expect(container.textContent).not.toContain('\u00b7');
  });
});

describe('Menu', () => {
  it('shows a heading and rich items with a second line', async () => {
    const onSelect = vi.fn();
    render(
      <Menu
        heading="Chapters"
        trigger={<button type="button">Chapters</button>}
        items={[
          { label: 'Rounding', description: 'The live session', current: true, onSelect },
          { label: 'Search chapters' },
        ]}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Chapters' }));
    expect(await screen.findByText('The live session')).toBeTruthy();
    await userEvent.click(screen.getByRole('menuitemradio', { name: /Rounding/ }));
    expect(onSelect).toHaveBeenCalledOnce();
  });
});

describe('Menu sizing', () => {
  it('keeps every row inside the menu: labels truncate, icons keep their size, rich rows stay one row', async () => {
    render(
      <Menu
        width={220}
        trigger={<button type="button">More</button>}
        items={[
          { label: 'A very long label that would run past the edge of the menu', icon: <svg /> },
          { label: 'Not for harbor', description: 'Stop suggesting react skills here' },
          { label: 'Install', icon: <svg />, description: 'To harbor', shortcut: '⌘I', trailing: 'new' },
        ]}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    const long = await screen.findByRole('menuitem', { name: /A very long label/ });
    // The label sits in its own element so it can end in an ellipsis.
    expect(long.querySelector('.menuLabel')?.textContent).toMatch(/^A very long label/);
    const plain = screen.getByRole('menuitem', { name: /Not for harbor/ });
    // No icon: no empty first column pushing the text right.
    expect(plain.querySelector('.menuLead')).toBeNull();
    expect(plain.className).toContain('noLead');
    const rich = screen.getByRole('menuitem', { name: /^Install/ });
    expect(rich.querySelector('.menuLead')).not.toBeNull();
    expect(rich.querySelector('.menuKey')?.textContent).toBe('⌘I');
    expect(rich.querySelector('.menuTrail')?.textContent).toBe('new');
  });

  it('styles grow rows and scroll a tall menu instead of fixing a height', async () => {
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    const css = readFileSync(path.join(__dirname, '../src/components/Surfaces.module.css'), 'utf8');
    const rule = (name: string) => new RegExp(`\\n\\.${name} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
    expect(rule('menuItem')).toContain('min-height: 32px');
    expect(rule('menuItem')).not.toMatch(/\n\s*height:/);
    expect(rule('menu')).toContain('overflow-y: auto');
    expect(rule('menuLabel')).toContain('text-overflow: ellipsis');
    expect(rule('menuItemRich')).toContain('grid-auto-flow: column');
    // Rows sit apart so the row in use and the hovered one never merge into one block.
    expect(rule('menu')).toContain('gap: 2px');
    const controls = readFileSync(path.join(__dirname, '../src/components/Controls.module.css'), 'utf8');
    expect(controls).toMatch(
      /\.selectMenu,\n\.selectMenu \[role='group'\],\n\.selectMenu \[role='group'\] > div \{[^}]*gap: 2px/,
    );
    const combobox = readFileSync(path.join(__dirname, '../src/components/Combobox.module.css'), 'utf8');
    expect(combobox).toMatch(/\.scroll,\n\.scroll > \[role='group'\] \{[^}]*gap: 2px/);
  });
});

describe('Menu choices', () => {
  it('marks the choice in use as checked, with a check on it alone', async () => {
    render(
      <Menu
        trigger={<button type="button">Effort</button>}
        items={[
          { label: 'Effort low', current: false },
          { label: 'Effort medium', current: true },
          { label: 'Clear chat' },
        ]}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
    const on = await screen.findByRole('menuitemradio', { name: 'Effort medium' });
    const off = screen.getByRole('menuitemradio', { name: 'Effort low' });
    expect(on.getAttribute('aria-checked')).toBe('true');
    expect(off.getAttribute('aria-checked')).toBe('false');
    expect(on.querySelector('svg')).not.toBeNull();
    expect(off.querySelector('svg')).toBeNull();
    // An item that isn't a choice stays a plain action.
    expect(screen.getByRole('menuitem', { name: 'Clear chat' }).hasAttribute('aria-checked')).toBe(false);
  });
});

describe('Toggle', () => {
  it('switches with Space and reports its state', async () => {
    const onChange = vi.fn();
    render(<Toggle checked={false} onChange={onChange} label="Keep the Mac awake" />);
    const sw = screen.getByRole('switch', { name: 'Keep the Mac awake' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    sw.focus();
    await userEvent.keyboard(' ');
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe('NumberField', () => {
  it('steps within its bounds with − and +', async () => {
    const onChange = vi.fn();
    render(<NumberField label="Work slots" value={1} min={1} max={16} onChange={onChange} />);
    expect((screen.getByRole('button', { name: 'Decrease Work slots' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Increase Work slots' }));
    expect(onChange).toHaveBeenCalledWith(2);
  });

  it('takes typing when you leave the field, clamped to its bounds, and steps with the arrow keys', async () => {
    const onChange = vi.fn();
    render(
      <NumberField label="Budget" value={10} min={0} max={500} step={5} unit="USD" onChange={onChange} />,
    );
    const box = screen.getByRole('spinbutton', { name: 'Budget' });
    expect(screen.getByText('USD')).toBeTruthy();
    await userEvent.clear(box);
    await userEvent.type(box, '900');
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.tab();
    expect(onChange).toHaveBeenLastCalledWith(500);
    await userEvent.click(box);
    await userEvent.keyboard('{ArrowDown}');
    expect(onChange).toHaveBeenLastCalledWith(495);
    await userEvent.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(onChange).toHaveBeenLastCalledWith(445);
  });

  it('keeps decimals to the step, and puts the value back when the text is not a number', async () => {
    const onChange = vi.fn();
    const onClear = vi.fn();
    render(
      <NumberField
        label="Tolerance"
        value={0.5}
        min={0}
        max={100}
        step={0.1}
        onChange={onChange}
        onClear={onClear}
      />,
    );
    const box = screen.getByRole('spinbutton', { name: 'Tolerance' }) as HTMLInputElement;
    await userEvent.click(screen.getByRole('button', { name: 'Increase Tolerance' }));
    expect(onChange).toHaveBeenLastCalledWith(0.6);
    await userEvent.clear(box);
    await userEvent.type(box, 'abc{Enter}');
    // The saved value is still 0.5 here: the test doesn't feed onChange back.
    expect(box.value).toBe('0.5');
    await userEvent.clear(box);
    await userEvent.tab();
    expect(onClear).toHaveBeenCalled();
  });
});

describe('PromptEditor', () => {
  it('switches between the text and its preview, keeping what you typed', async () => {
    const onBlur = vi.fn();
    render(
      <PromptEditor
        aria-label="Review prompt"
        defaultValue="Look for **bugs**"
        renderPreview={(t) => <div data-testid="md">{t.replace(/\*\*/g, '')}</div>}
        actions={<button type="button">Reset to default</button>}
        onBlur={onBlur}
      />,
    );
    const text = screen.getByRole('textbox', { name: 'Review prompt' });
    await userEvent.type(text, ' and tests');
    await userEvent.click(screen.getByRole('radio', { name: 'Preview' }));
    expect(onBlur).toHaveBeenCalled();
    expect(screen.getByTestId('md').textContent).toBe('Look for bugs and tests');
    expect(screen.getByRole('button', { name: 'Reset to default' })).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'Edit' }));
    expect((screen.getByRole('textbox', { name: 'Review prompt' }) as HTMLTextAreaElement).value).toBe(
      'Look for **bugs** and tests',
    );
  });
});

describe('Count', () => {
  it('hides when zero', () => {
    const { container } = render(<Count value={0} />);
    expect(container.textContent).toBe('');
  });
});

describe('Field', () => {
  it('links the label, hint and error', () => {
    render(
      <Field label="Name" hint="Shown in the sidebar" error="Name is required">
        {({ id, describedBy, invalid }) => (
          <Input id={id} aria-describedby={describedBy} aria-invalid={invalid} />
        )}
      </Field>,
    );
    const input = screen.getByLabelText('Name');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toContain('-error');
    expect(screen.getByRole('alert').textContent).toBe('Name is required');
  });
});

describe('Dialog', () => {
  it('closes on Escape', async () => {
    const onOpenChange = vi.fn();
    render(
      <Dialog
        open
        onOpenChange={onOpenChange}
        title="New space"
        description="Starts now and opens right away."
      >
        <Input aria-label="Name" />
      </Dialog>,
    );
    expect(screen.getByRole('dialog', { name: 'New space' })).toBeTruthy();
    await act(async () => {
      await userEvent.keyboard('{Escape}');
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('Tabs', () => {
  it('switches tabs', async () => {
    const onChange = vi.fn();
    render(
      <Tabs
        label="Review"
        value="overview"
        onChange={onChange}
        tabs={[
          { value: 'overview', label: 'Overview' },
          { value: 'files', label: 'Files' },
        ]}
      />,
    );
    await userEvent.click(screen.getByRole('tab', { name: 'Files' }));
    expect(onChange).toHaveBeenCalledWith('files');
  });
});

describe('gauges', () => {
  it('shows a meter with its value and level marks', () => {
    render(<Meter value={0.523} ticks={[0.45, 0.3]} label="Free memory" />);
    const meter = screen.getByRole('meter', { name: 'Free memory' });
    expect(meter.getAttribute('aria-valuenow')).toBe('52');
    expect(meter.querySelectorAll('u')).toHaveLength(2);
  });

  it('fills one pip per slot in use and marks room', () => {
    render(<SlotPips capacity={4} used={1} room={1} label="1 of 4 slots in use" />);
    const pips = screen.getByRole('img', { name: '1 of 4 slots in use' }).querySelectorAll('i');
    expect([...pips].map((p) => p.dataset.state ?? '')).toEqual(['on', 'room', '', '']);
  });

  it('opens a popover from its trigger', async () => {
    render(
      <Popover label="Run at once" trigger={<button type="button">Slots</button>}>
        <p>Inside</p>
      </Popover>,
    );
    expect(screen.queryByText('Inside')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Slots' }));
    expect(await screen.findByText('Inside')).toBeTruthy();
  });
});

describe('FloatingNotice', () => {
  it('is a live status with an optional spinner', () => {
    const { container, rerender } = render(<FloatingNotice busy>Waking language servers…</FloatingNotice>);
    expect(screen.getByRole('status').textContent).toBe('Waking language servers…');
    expect(container.querySelector('[aria-hidden="true"]')).toBeTruthy();
    rerender(<FloatingNotice>Done</FloatingNotice>);
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  });
});

describe('Skeleton', () => {
  it('holds the lines it is given and says what is loading', () => {
    render(<Skeleton lines={3} label="Loading skills" />);
    const s = screen.getByRole('status', { name: 'Loading skills' });
    expect(s.getAttribute('aria-busy')).toBe('true');
    expect(s.children.length).toBe(3);
    expect((s.children[2] as HTMLElement).style.width).toBe('60%');
  });
});

describe('Wizard', () => {
  const steps = [
    { id: 'a', label: 'First' },
    { id: 'b', label: 'Second' },
  ] as const;
  it('has Back on the left, Continue on the right and Close at the top, and locks Close while busy', async () => {
    const onOpenChange = vi.fn();
    const onBack = vi.fn();
    const onNext = vi.fn();
    const ui = (busy: boolean, back: boolean) => (
      <Wizard
        open
        onOpenChange={onOpenChange}
        title="Make a thing"
        icon={<svg />}
        steps={steps}
        step={back ? 'b' : 'a'}
        onStep={() => {}}
        busy={busy}
        footer={
          <WizardFooter
            {...(back ? { onBack } : {})}
            status="Working"
            next={{ label: 'Continue', onClick: onNext }}
          />
        }
      >
        <p>Body</p>
      </Wizard>
    );
    const { rerender } = render(ui(false, false));
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    rerender(ui(true, true));
    expect(screen.getByRole('button', { name: 'Close' }).hasAttribute('disabled')).toBe(true);
    const names = screen.getAllByRole('button').map((b) => b.textContent);
    expect(names.slice(-2)).toEqual(['Back', 'Continue']);
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onBack).toHaveBeenCalledOnce();
    expect(onNext).toHaveBeenCalledOnce();
    expect(screen.getByText('Working')).toBeTruthy();
    // The icon beside the title is a picture, not a control.
    expect(screen.getByRole('heading', { name: 'Make a thing' }).querySelector('button')).toBeNull();
  });
});

describe('ContextMenu', () => {
  it('opens on right-click with the same rows as Menu, and leaves the click alone', async () => {
    const onClick = vi.fn();
    const onHide = vi.fn();
    render(
      <ContextMenu
        items={[
          { label: 'Hide from sidebar', icon: <svg />, onSelect: onHide },
          { label: 'Sidebar settings', disabled: true, separatorBefore: true },
        ]}
      >
        <button type="button" onClick={onClick}>
          Skills
        </button>
      </ContextMenu>,
    );
    const target = screen.getByRole('button', { name: 'Skills' });
    await userEvent.click(target);
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();

    await userEvent.pointer({ keys: '[MouseRight]', target });
    const menu = await screen.findByRole('menu');
    expect(menu.className).toContain('menu');
    const hide = screen.getByRole('menuitem', { name: 'Hide from sidebar' });
    expect(hide.className).toContain('menuItem');
    expect(hide.querySelector('.menuLabel')?.textContent).toBe('Hide from sidebar');
    expect(screen.getByRole('menuitem', { name: 'Sidebar settings' }).getAttribute('data-disabled')).toBe('');
    await userEvent.click(hide);
    expect(onHide).toHaveBeenCalledOnce();
  });

  it('shows no menu of its own without items', async () => {
    render(
      <ContextMenu items={[]}>
        <button type="button">Home</button>
      </ContextMenu>,
    );
    await userEvent.pointer({ keys: '[MouseRight]', target: screen.getByRole('button', { name: 'Home' }) });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
