import { describe, expect, it } from 'vitest';
import { REREGISTERED } from '@strukt/editor/workbench';
import { TERMINAL_ENV_OWNER, terminalMutators, terminalsThroughStrukt } from './terminalEnv';

describe("a space's terminals in its editor", () => {
  it('replaces each variable when a terminal starts, as the built-in extension', () => {
    const map = terminalMutators({ STRUKT_SPACE_ID: 'spc_1', STRUKT_PROCESS: 'terminal', PORT: '40100' });
    expect([...map.keys()]).toEqual(['STRUKT_SPACE_ID', 'STRUKT_PROCESS', 'PORT']);
    // 1 is the workbench's Replace.
    expect(map.get('PORT')).toEqual({
      variable: 'PORT',
      value: '40100',
      type: 1,
      options: { applyAtProcessCreation: true },
    });
    expect(TERMINAL_ENV_OWNER).toBe('strukt.strukt-vscode');
  });

  it("sends the workbench's terminal commands to the app, and nothing else (ADR 0064)", async () => {
    const ran: string[] = [];
    let opened = 0;
    const execute = terminalsThroughStrukt(
      async (id) => {
        ran.push(id);
        return id;
      },
      () => opened++,
    );
    expect(await execute('workbench.action.terminal.toggleTerminal')).toBeUndefined();
    expect(await execute('workbench.action.terminal.new')).toBeUndefined();
    expect(opened).toBe(2);
    expect(await execute('workbench.action.files.save')).toBe('workbench.action.files.save');
    expect(ran).toEqual(['workbench.action.files.save']);
  });

  it('still sends a command the workbench registers again to the dock, through the command service', async () => {
    let opened = 0;
    const execute = terminalsThroughStrukt(
      async () => 'ran',
      () => opened++,
    );
    for (const id of REREGISTERED) await execute(id);
    expect(opened).toBe(REREGISTERED.size);
  });
});
