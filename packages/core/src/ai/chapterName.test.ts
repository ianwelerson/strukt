import { describe, expect, it } from 'vitest';
import { cleanTitle, nameFromText } from './chapters';

describe('chapter names', () => {
  it('takes the start of your first message when no model names it', () => {
    expect(nameFromText('fix the **rounding** on yearly prices, please.')).toBe(
      'Fix the rounding on yearly prices',
    );
    expect(nameFromText('```ts\nconst x = 1\n``` why?')).toBe('Why');
    expect(nameFromText('   ')).toBe('');
  });

  it("cuts a small model's reply to one clean line", () => {
    expect(cleanTitle('"Yearly price rounding."\nMore text')).toBe('Yearly price rounding');
    expect(cleanTitle('Title: Board columns')).toBe('Board columns');
  });
});
