/**
 * The agent guard (ADR 0003). Every tool call an agent makes is decided here:
 *
 * - `deny`: a refusal rule matched (rules.ts) or the mode forbids it. The agent is told why.
 * - `ask`: not on the allowlist (allowlist.ts). It becomes an approval card.
 * - `allow`: every simple command is allowlisted and no rule refuses it.
 *
 * Deny wins over allow. Anything the guard can't resolve is never a silent allow. The OS
 * sandbox (sandbox.ts) holds the hard limits even when this is wrong.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { allowCommand, programName, type Allowed } from './allowlist';
import { LAUNCHERS } from './launchers';
import { parseBash, type SimpleCommand } from './bash';
import { cwdsOf, formTouches, inside, pathForms, spellings, type Cwds } from './paths';
import {
  RAW_PUSH_REASON,
  checkCommand,
  gitSubcommand,
  obfuscated,
  pathContext,
  READ_ONLY_MODES,
  secretPaths,
  touchesStruktData,
  type PolicyContext,
} from './rules';
import { literalWord } from './words';
import { realDataInCommand, realDataInTool } from './real-data';
import { bigDelete, levelAllows, levelOf } from './levels';

export type Verdict = 'allow' | 'ask' | 'deny';

export interface GuardDecision {
  verdict: Verdict;
  /** The refusal rule that matched (`deny`), or `allowlist` (`ask`). */
  rule?: string;
  /** For the agent (on deny) and the approval card (on ask): what and why, in plain words. */
  reason?: string;
  /**
   * On ask: the command prefix (`pnpm install`) or MCP tool you may allow for good in this
   * project, when one rule covers everything that asked. Never for launchers, shells or
   * interpreters given code.
   */
  alwaysAllow?: string;
}

/** Programs that run whatever they're given: an always-allow for them would allow anything. */
const NEVER_ALWAYS = new Set([
  ...LAUNCHERS,
  'sh',
  'bash',
  'zsh',
  'fish',
  'dash',
  'ksh',
  'csh',
  'tcsh',
  'eval',
  'exec',
  'source',
  '.',
  'sudo',
  'doas',
  'su',
  'osascript',
  'open',
  'ssh',
  'scp',
  'rsync',
  // Network clients: allowed for good, they could send anything anywhere.
  'curl',
  'wget',
  'nc',
  'ncat',
  'socat',
  'telnet',
  'ftp',
]);
/** Interpreters: allowed for good only with a script or subcommand named, never `-c`/`-e` code. */
const INTERPRETERS = /^(node|deno|bun|python[\d.]*|ruby|perl|php|lua|java|swift)$/;

/**
 * The prefix an always-allow covers for one command (`pnpm install`, `make`), or null when it
 * can't safely have one: built at runtime, inside a launcher or `bash -c`, a script fed from a
 * pipe, a variable set on it, or a program that runs arbitrary code.
 */
export function alwaysAllowPrefix(cmd: SimpleCommand): string | null {
  const name = cmd.name;
  if (!name || name === '<redirect>' || cmd.nested || cmd.via || cmd.launches || cmd.unresolved) return null;
  if (cmd.runs || cmd.assigns.length || cmd.args.some((a) => a === undefined)) return null;
  if (!/^[\w@./+:-]+$/.test(name)) return null;
  const base = path.basename(name);
  if (NEVER_ALWAYS.has(base)) return null;
  const first = cmd.args[0];
  const sub = first && /^[\w@.+:/-]+$/.test(first) && !first.startsWith('-') ? first : undefined;
  if (INTERPRETERS.test(base) && !sub) return null;
  return sub ? `${name} ${sub}` : name;
}

/** True when a stored always-allow (`pnpm install`, `make`) covers this command. */
function coveredBy(cmd: SimpleCommand, rules: readonly string[]): boolean {
  if (!rules.length) return false;
  const prefix = alwaysAllowPrefix(cmd);
  if (!prefix) return false;
  const words = [cmd.name!, ...(cmd.args as string[])];
  return rules.some((r) => {
    const want = r.split(' ').filter(Boolean);
    return want.length > 0 && want.every((w, i) => words[i] === w);
  });
}

const ALLOW: GuardDecision = { verdict: 'allow' };
const deny = (rule: string, reason: string): GuardDecision => ({ verdict: 'deny', rule, reason });

/** Raw pushes never run from an agent; Strukt pushes the space's branch itself (D7.8). */
function isRawPush(cmd: SimpleCommand): boolean {
  if (programName(cmd) !== 'git' && cmd.name && !cmd.name.endsWith('/git')) return false;
  const { sub, rest } = gitSubcommand(cmd.args);
  if (sub === 'push' || sub === 'send-pack' || sub === 'http-push') return true;
  return sub === 'subtree' && rest.includes('push');
}

function decideCommands(commands: SimpleCommand[], ctx: PolicyContext): GuardDecision {
  const cwds = cwdsOf(commands, pathContext(ctx));
  for (const cmd of commands) {
    const d = checkCommand(cmd, cwds, ctx);
    if (!d.allow) return deny(d.rule!, d.reason!);
    if (isRawPush(cmd)) return deny('push-through-strukt', RAW_PUSH_REASON);
  }
  const asks: Allowed[] = [];
  const recheck = (inner: SimpleCommand): Allowed => {
    const d = checkCommand(inner, cwds, ctx);
    if (!d.allow) return { ok: false, reason: d.reason!, kind: 'other' };
    return allowCommand(inner, cwds, ctx, recheck);
  };
  const offers = new Set<string | null>();
  const level = levelOf(ctx);
  for (const cmd of commands) {
    const a = allowCommand(cmd, cwds, ctx, recheck);
    if (a.ok) {
      // A big delete asks below Don't ask, even where the allowlist runs it (ADR 0058).
      const big = level === 'full' || ctx.mode !== 'space' ? undefined : bigDelete(cmd, cwds, ctx);
      if (big) {
        asks.push({ ok: false, reason: big, kind: 'write' });
        offers.add(null);
      }
      continue;
    }
    // You allowed this for good in this project (never past a refusal rule, checked above).
    if (!READ_ONLY_MODES.includes(ctx.mode) && coveredBy(cmd, ctx.alwaysAllow ?? [])) continue;
    // The space's approval level runs it.
    if (levelAllows(level, cmd, cwds, ctx)) continue;
    asks.push(a);
    offers.add(alwaysAllowPrefix(cmd));
  }
  if (!asks.length) return ALLOW;
  const readOnly = READ_ONLY_MODES.includes(ctx.mode);
  const blocked = asks.find((a) => !a.ok && a.kind !== 'read');
  if (readOnly && blocked && !blocked.ok)
    return deny('read-only-mode', `This session is read-only (${ctx.mode} mode). ${blocked.reason}`);
  const reasons = [...new Set(asks.map((a) => (a.ok ? '' : a.reason)))];
  const [offer] = offers;
  return {
    verdict: 'ask',
    rule: 'allowlist',
    reason: reasons.join(' '),
    ...(offers.size === 1 && offer && !readOnly ? { alwaysAllow: offer } : {}),
  };
}

/** Decides a bash command an agent wants to run. */
export function guardBash(script: string, ctx: PolicyContext): GuardDecision {
  try {
    if (obfuscated(script))
      return deny('obfuscation', 'Commands built at runtime from encoded text are not allowed.');
    const { commands, opaque } = parseBash(script);
    if (opaque)
      return deny(
        'obfuscation',
        'Part of this command is built at runtime or can’t be parsed, so it can’t be checked.',
      );
    return decideCommands(commands, ctx);
  } catch {
    return deny('obfuscation', 'This command couldn’t be checked.');
  }
}

/** Tools that only read files. */
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead']);
/** Tools that write files. */
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
/** Tools with no effect outside the session. */
const SESSION_TOOLS = new Set([
  'TodoWrite',
  'Task',
  'Agent',
  'TaskOutput',
  'BashOutput',
  'KillBash',
  'KillShell',
  'ExitPlanMode',
  'EnterPlanMode',
  'AskUserQuestion',
  'ListMcpResources',
  'ReadMcpResource',
  'ToolSearch',
  'Skill',
  'SlashCommand',
]);
const WEB_TOOLS = new Set(['WebFetch', 'WebSearch']);

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

function pathCheck(
  file: string | undefined,
  ctx: PolicyContext,
  write: boolean,
  tool: string,
): GuardDecision {
  if (!file)
    return write ? { verdict: 'ask', rule: 'allowlist', reason: `${tool} without a file path.` } : ALLOW;
  const pctx = pathContext(ctx);
  const cwds: Cwds = { dirs: [ctx.spaceRoot], unknown: false };
  const forms = pathForms(literalWord(file), cwds, pctx) ?? [];
  for (const f of forms)
    for (const s of secretPaths(ctx))
      if (s === ctx.struktHome ? touchesStruktData(f, ctx, false) : formTouches(f, s, pctx, false))
        return s === ctx.struktHome
          ? deny('secrets', "Strukt's own data is off limits to agents.")
          : deny('secrets', 'SSH keys, cloud credentials and the Keychain are off limits.');
  if (!write) {
    // A review reads the PR's checkout, nothing else of yours: its text comes from the PR's
    // author, and what it reads it could pass on.
    if (
      ctx.mode === 'review' &&
      !forms.every((f) => spellings(f.path, pctx).every((n) => inside(n, ctx.spaceRoot)))
    )
      return deny('read-only-mode', `A review reads only the PR's checkout (${file}).`);
    return ALLOW;
  }
  // Same checks as a shell write, so Write and Edit can't do what `echo >` can't.
  const fake: SimpleCommand = {
    name: '<redirect>',
    args: [],
    words: [],
    writes: [literalWord(file)],
    reads: [],
    assigns: [],
    unsets: [],
    nested: false,
    text: `${tool} ${file}`,
  };
  const d = checkCommand(fake, cwds, ctx);
  if (!d.allow) return deny(d.rule!, d.reason!);
  const outside = !forms.every((f) =>
    spellings(f.path, pctx).every((n) =>
      [
        ctx.spaceRoot,
        ...(ctx.allowedWrites ?? []),
        ...(ctx.mode === 'planning' && ctx.notesDir ? [ctx.notesDir] : []),
      ].some((r) => inside(n, r)),
    ),
  );
  if (outside)
    return { verdict: 'ask', rule: 'allowlist', reason: `${tool} writes outside the space (${file}).` };
  return ALLOW;
}

/**
 * Decides any tool call. `input` is the tool's own input object. MCP tools from Strukt's own
 * server (`mcp__strukt__…`) are allowed; other MCP tools ask unless the caller trusts them.
 */
export function guardTool(
  tool: string,
  input: Record<string, unknown>,
  ctx: PolicyContext,
  options: { trustedMcpServers?: readonly string[] } = {},
): GuardDecision {
  const realData = (rule: { text: string } | undefined) =>
    rule
      ? deny(
          'real-data',
          `This request creates real data (${rule.text}). The project lists it, so it is never sent from a space.`,
        )
      : undefined;
  if (tool === 'Bash') {
    const command = str(input.command);
    if (!command) return deny('obfuscation', 'An empty command can’t be checked.');
    return realData(realDataInCommand(command, ctx.realData ?? [])) ?? guardBash(command, ctx);
  }
  const fromTool = realData(realDataInTool(input, ctx.realData ?? []));
  if (fromTool) return fromTool;
  if (READ_TOOLS.has(tool))
    return pathCheck(str(input.file_path) ?? str(input.path) ?? str(input.notebook_path), ctx, false, tool);
  if (WRITE_TOOLS.has(tool)) {
    const file = str(input.file_path) ?? str(input.notebook_path);
    if (READ_ONLY_MODES.includes(ctx.mode) && !(ctx.mode === 'planning' && ctx.notesDir && file)) {
      return deny('read-only-mode', `This session is read-only (${ctx.mode} mode).`);
    }
    return pathCheck(file, ctx, true, tool);
  }
  if (SESSION_TOOLS.has(tool)) return ALLOW;
  // A review doesn't use the web: nothing it read leaves that way.
  if (WEB_TOOLS.has(tool))
    return ctx.mode === 'review' ? deny('read-only-mode', 'A review doesn’t use the web.') : ALLOW;
  if (tool.startsWith('mcp__')) {
    const server = tool.split('__')[1] ?? '';
    if (server === 'strukt' || (options.trustedMcpServers ?? []).includes(server)) return ALLOW;
    // An MCP tool you allowed for good in this project: by its full name.
    if (!READ_ONLY_MODES.includes(ctx.mode) && (ctx.alwaysAllow ?? []).includes(tool)) return ALLOW;
    return {
      verdict: 'ask',
      rule: 'allowlist',
      reason: `${tool.split('__').slice(2).join('__')} from ${server}.`,
      ...(READ_ONLY_MODES.includes(ctx.mode) ? {} : { alwaysAllow: tool }),
    };
  }
  return { verdict: 'ask', rule: 'allowlist', reason: `${tool} isn’t a tool Strukt knows.` };
}

/**
 * The project's own scripts and tasks: package.json scripts at the space root and in the
 * packages it lists, plus turbo tasks. Read when a session starts; the allowlist uses names
 * only, never the script text (that runs under the sandbox).
 */
export function projectScripts(root: string): string[] {
  const out = new Set<string>();
  const readJson = (file: string): Record<string, unknown> | undefined => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  };
  const pkg = readJson(path.join(root, 'package.json'));
  for (const name of Object.keys((pkg?.scripts as Record<string, unknown> | undefined) ?? {})) out.add(name);
  const turbo = readJson(path.join(root, 'turbo.json'));
  const tasks = (turbo?.tasks ?? turbo?.pipeline) as Record<string, unknown> | undefined;
  for (const name of Object.keys(tasks ?? {})) out.add(name.replace(/^[^#]*#/, ''));
  return [...out].filter((n) => /^[\w:.@/-]+$/.test(n));
}
