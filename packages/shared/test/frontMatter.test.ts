import { describe, expect, it } from 'vitest';
import { frontMatterText, readFrontMatter } from '../src/frontMatter';

describe('front matter', () => {
  it('reads YAML: quotes, colons, folded and multi-line values', () => {
    const { data, body } = readFrontMatter(
      '---\nname: "deploy: staging"\ndescription: >\n  Ships the branch\n  to staging\nallowed-tools: [Bash, Read]\n---\nDo it.\n',
    );
    expect(data).toEqual({
      name: 'deploy: staging',
      description: 'Ships the branch to staging\n',
      'allowed-tools': ['Bash', 'Read'],
    });
    expect(body).toBe('Do it.\n');
    expect(frontMatterText(data.description)).toBe('Ships the branch to staging');
  });

  it('keeps every key when one line is not quite YAML', () => {
    const { data } = readFrontMatter(
      '---\ndescription: Review a PR\nargument-hint: [pr-number] [priority]\nmodel: fast\n---\nbody',
    );
    expect(data.description).toBe('Review a PR');
    expect(data['argument-hint']).toBe('[pr-number] [priority]');
    expect(data.model).toBe('fast');
  });

  it('turns a list hint back into its text, and handles CRLF, BOM and empty blocks', () => {
    expect(frontMatterText(readFrontMatter('---\nargument-hint: [file]\n---\n').data['argument-hint'])).toBe(
      '[file]',
    );
    expect(readFrontMatter('\uFEFF---\r\ndescription: Hi\r\n---\r\nBody').data).toEqual({
      description: 'Hi',
    });
    expect(readFrontMatter('---\n---\nBody')).toEqual({ data: {}, body: 'Body' });
    expect(readFrontMatter('No front matter')).toEqual({ data: {}, body: 'No front matter' });
    expect(readFrontMatter('---\n- a\n- b\n---\nBody').data).toEqual({});
  });
});
