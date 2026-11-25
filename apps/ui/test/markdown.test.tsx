import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Markdown } from '../src/ai/Markdown';

describe('chat markdown', () => {
  it('draws lists, code blocks, tables, headings and safe links', () => {
    const text = [
      '## Plan',
      '',
      '1. Read `limits.ts`',
      '2. Fix the **counter**',
      '',
      '```ts',
      'const a = 1;',
      '```',
      '',
      '| File | Change |',
      '| --- | --- |',
      '| a.ts | moved |',
      '',
      'See [the docs](https://example.com) and [a file](file:///etc/passwd).',
      '',
      '<script>alert(1)</script>',
    ].join('\n');
    const { container } = render(<Markdown text={text} />);
    expect(screen.getByText('Plan')).toBeTruthy();
    expect(container.querySelectorAll('ol li')).toHaveLength(2);
    expect(container.querySelector('pre code')?.textContent).toBe('const a = 1;');
    expect(container.querySelectorAll('table td')).toHaveLength(2);
    const link = screen.getByRole('link', { name: 'the docs' });
    expect(link.getAttribute('href')).toBe('https://example.com');
    expect(link.getAttribute('target')).toBe('_blank');
    // Other schemes stay text, and HTML is never rendered.
    expect(screen.queryByRole('link', { name: 'a file' })).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
  });
});
