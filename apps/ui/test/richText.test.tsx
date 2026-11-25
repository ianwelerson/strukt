import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RichText } from '../src/ai/Timeline';

describe('RichText', () => {
  it('renders inline code and bold, and leaves lone asterisks alone', () => {
    const { container } = render(<RichText text={'Use `formatPrice`: **$24.17/month**, not 2 * 3 or **.'} />);
    expect(container.querySelector('code')?.textContent).toBe('formatPrice');
    expect(container.querySelector('strong')?.textContent).toBe('$24.17/month');
    expect(container.textContent).toBe('Use formatPrice: $24.17/month, not 2 * 3 or **.');
  });
});
