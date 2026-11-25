import { describe, expect, it } from 'vitest';
import { parseCommandFile } from '../src/ai/commands';

describe('slash command files', () => {
  it('reads the description and hint from YAML front matter', () => {
    expect(
      parseCommandFile(
        '---\ndescription: "Fix: the failing test"\nargument-hint: [test-name]\n---\nFix $ARGUMENTS.\n',
      ),
    ).toEqual({ description: 'Fix: the failing test', hint: '[test-name]', body: 'Fix $ARGUMENTS.' });
  });

  it('reads folded descriptions and hints that are not quite YAML', () => {
    expect(
      parseCommandFile(
        '---\ndescription: >-\n  Review a PR\n  carefully\nargument-hint: [pr-number] [priority]\n---\nReview $1',
      ),
    ).toEqual({ description: 'Review a PR carefully', hint: '[pr-number] [priority]', body: 'Review $1' });
  });

  it('falls back to the first line when there is no description', () => {
    expect(parseCommandFile('# Standup\nWrite my standup.')).toEqual({
      description: 'Standup',
      body: '# Standup\nWrite my standup.',
    });
    expect(parseCommandFile('---\nmodel: fast\n---\nShip it')).toEqual({
      description: 'Ship it',
      body: 'Ship it',
    });
  });
});
