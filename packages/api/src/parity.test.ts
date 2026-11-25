/**
 * Parity: one router feeds the UI, the CLI, the TUI and Home's tools, so every procedure must
 * say where it lives in each. This walks the router and checks the meta is complete.
 *
 * Every procedure not marked `never` must also be one of Home's tools, with only `read` ones
 * running without a card. A later delivery checks UI entries against apps/ui's screens.
 */
import { homeToolProcedures, routerTools, toolNameOf } from '@strukt/home';
import { describe, expect, it } from 'vitest';
import { CLI_GROUPS, listProcedures, TIERS } from './index';

const procedures = listProcedures();

describe('router parity', () => {
  it('has procedures to check', () => {
    expect(procedures.length).toBeGreaterThanOrEqual(10);
  });

  it.each(procedures.map((p) => [p.path, p] as const))('%s declares complete meta', (_path, p) => {
    expect(p.meta, 'missing .meta({...})').toBeDefined();
    const meta = p.meta!;
    expect(TIERS).toContain(meta.tier);
    expect(meta.title?.trim(), 'title').toBeTruthy();
    expect(meta.description?.trim(), 'description').toBeTruthy();
    expect(meta.description, 'description ends with a period').toMatch(/\.$/);
    expect(meta.ui, 'ui entry').toMatch(/^[a-z][a-z0-9-]*(\/[a-z0-9-]+)*$/);
    expect(meta.cli, 'cli command').toMatch(/^[a-z][a-z0-9-]*( [a-z][a-z0-9-]*)*$/);
  });

  it('gives every procedure its own CLI command', () => {
    const commands = procedures.map((p) => p.meta?.cli);
    expect(new Set(commands).size).toBe(commands.length);
    // A command can't also be a group (`daemon` and `daemon stop`).
    for (const cli of commands) {
      const asGroup = commands.filter((c) => c !== cli && c?.startsWith(`${cli} `));
      expect(asGroup, `${cli} is both a command and a group`).toEqual([]);
    }
  });

  it('describes every CLI group, and aliases never clash with a command', () => {
    const commands = procedures.map((p) => p.meta?.cli ?? '');
    for (const cli of commands) {
      const words = cli.split(' ');
      if (words.length > 1) expect(CLI_GROUPS[words[0]!], `CLI_GROUPS.${words[0]}`).toBeTruthy();
    }
    for (const alias of procedures.flatMap((p) => p.meta?.cliAliases ?? [])) {
      expect(commands, `alias ${alias}`).not.toContain(alias);
      expect(alias).toMatch(/^[a-z][a-z0-9-]*( [a-z][a-z0-9-]*)*$/);
    }
  });

  it("fills a card only from a read procedure that takes the action's own input", () => {
    for (const p of procedures.filter((x) => x.meta?.card)) {
      expect(p.meta?.tier, `${p.path} has a card, so it asks first`).toBe('confirm');
      const card = procedures.find((x) => x.path === p.meta!.card);
      expect(card?.meta?.tier, `${p.path}'s card ${p.meta!.card} is a read`).toBe('read');
      expect(card?.input, `${p.meta!.card} takes ${p.path}'s input`).toBe(p.input);
    }
  });

  it('only lets Home change things after asking', () => {
    for (const p of procedures.filter((p) => p.kind === 'mutation')) {
      expect(p.meta?.tier, `${p.path} changes state, so Home must ask first or never call it`).not.toBe(
        'read',
      );
    }
  });

  it('gives Home a tool for every procedure not marked never', async () => {
    const confirmed: string[] = [];
    const tools = routerTools(procedures, {
      call: async () => 'read',
      confirm: async (p) => {
        confirmed.push(p.path);
        return { actionId: 'hac_1' };
      },
      features: () => true,
    });
    const names = new Set(tools.map((t) => t.name));
    expect(names.size).toBe(tools.length);
    for (const p of procedures.filter((p) => p.kind !== 'subscription' && p.meta?.tier !== 'never'))
      expect(names, `${p.path} has no Home tool`).toContain(toolNameOf(p.path));
    for (const p of procedures.filter((p) => p.meta?.tier === 'never'))
      expect(names, `${p.path} is never Home's`).not.toContain(toolNameOf(p.path));
    for (const t of tools) expect(t.name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(homeToolProcedures(procedures).length).toBe(tools.length);
  });

  it("only runs Home's read tools; the rest make a confirmation card", async () => {
    const tools = routerTools(procedures, {
      call: async (path) => ({ ran: path }),
      confirm: async () => ({ actionId: 'hac_1' }),
      features: () => true,
    });
    const read = tools.find((t) => t.name === 'spaces_list')!;
    expect(read.readOnly).toBe(true);
    expect((await read.run({})).text).toContain('spaces.list');
    const write = tools.find((t) => t.name === 'queue_addBrief')!;
    expect(write.readOnly).toBe(false);
    const out = await write.run({ title: 'Pricing toggle', projectId: 'p_1' });
    expect(out.text).toContain('Nothing has run yet');
    // Bad arguments come back as an error, and no card is made.
    expect((await write.run({ title: '' })).isError).toBe(true);
  });

  it('leaves out the tools of a feature that is off', () => {
    const tools = routerTools(procedures, {
      call: async () => null,
      confirm: async () => ({ actionId: 'x' }),
      features: (id) => id !== 'reviews' && id !== 'work',
    });
    expect(tools.some((t) => t.name.startsWith('codeReview_'))).toBe(false);
    expect(tools.some((t) => t.name.startsWith('queue_') || t.name.startsWith('work_'))).toBe(false);
    expect(tools.some((t) => t.name === 'spaces_list')).toBe(true);
  });
});
