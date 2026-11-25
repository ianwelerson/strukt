import { listProcedures } from '@strukt/api';
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { buildProgram, type CliDeps } from './program';

const noop = async () => null;
const deps: CliDeps = {
  version: '0',
  connect: noop,
  startDaemon: async () => ({ pid: 0, started: false }),
  out: () => {},
  err: () => {},
  interrupted: () => new Promise(() => {}),
};

function find(root: Command, words: string[]): Command | undefined {
  let node: Command | undefined = root;
  for (const w of words) node = node?.commands.find((c) => c.name() === w);
  return node;
}

describe('CLI parity', () => {
  const program = buildProgram(deps);

  it.each(listProcedures().map((p) => [p.path, p] as const))('%s has its CLI command', (_path, p) => {
    const command = find(program, p.meta!.cli!.split(' '));
    expect(command, `strukt ${p.meta?.cli}`).toBeDefined();
    expect(command!.description()).toBe(p.meta!.description);
    expect(command!.options.some((o) => o.long === '--json')).toBe(true);
  });
});
