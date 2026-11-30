// Claude Code PreToolUse hook for Strukt's check agents (the code review, the preview check):
// they only read. File edits are refused, and a shell command runs only when every part of it is
// a command that reads: git's reading commands, file viewers and search, the orca CLI's browser
// commands, and cp of a screenshot into this check's evidence folder.
// Prints Claude's deny decision, or nothing to let the call through.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const EVIDENCE = process.env.STRUKT_EVIDENCE_DIR ? resolve(process.env.STRUKT_EVIDENCE_DIR) : null;

const GIT_READS = new Set([
  'diff',
  'log',
  'show',
  'status',
  'rev-parse',
  'ls-files',
  'ls-tree',
  'blame',
  'merge-base',
  'grep',
  'cat-file',
  'shortlog',
  'describe',
  'name-rev',
]);
const READERS = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'rg',
  'sort',
  'uniq',
  'cut',
  'tr',
  'diff',
  'file',
  'stat',
  'du',
  'pwd',
  'echo',
  'printf',
  'jq',
  'sleep',
  'true',
  'which',
  'basename',
  'dirname',
  'realpath',
  'cd',
]);
const ORCA_READS = new Set([
  'tab',
  'goto',
  'reload',
  'back',
  'forward',
  'snapshot',
  'screenshot',
  'full-screenshot',
  'viewport',
  'set',
  'wait',
  'eval',
  'console',
  'scroll',
  'hover',
  'click',
  'keypress',
  'skills',
  'status',
]);

/** Splits a command line into words, keeping quoted text whole. Null when it can't be read safely. */
function words(text) {
  const out = [];
  let cur = '';
  let quote = null;
  let any = false;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      any = true;
    } else if (/\s/.test(ch)) {
      if (cur || any) out.push(cur);
      cur = '';
      any = false;
    } else cur += ch;
  }
  if (quote) return null;
  if (cur || any) out.push(cur);
  return out;
}

/** Why one part of a command isn't allowed, or null when it only reads. */
function partProblem(part) {
  const w = words(part);
  if (!w) return 'a quote that never closes';
  if (!w.length) return null;
  const [cmd, ...args] = w;
  const name = cmd.split('/').pop();
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(cmd)) return 'setting variables';
  if (name === 'git') {
    const sub = args.find((a) => !a.startsWith('-'));
    if (!sub || !GIT_READS.has(sub)) return `git ${sub ?? ''}`.trim();
    if (args.some((a) => a === '--output' || a.startsWith('--output=') || a === '-o'))
      return 'git with --output';
    return null;
  }
  if (name === 'orca') {
    const sub = args[0];
    return sub && ORCA_READS.has(sub) ? null : `orca ${sub ?? ''}`.trim();
  }
  if (name === 'find')
    return args.some((a) => /^-(exec|execdir|delete|ok|okdir|fprint|fprintf|fls)$/.test(a))
      ? 'find with actions'
      : null;
  if (name === 'sed')
    return args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place')) ? 'sed -i' : null;
  if (name === 'curl') {
    const bad = args.find((a) =>
      /^(-X|--request|-d|--data.*|-F|--form.*|-T|--upload-file|-o|--output|-O|--remote-name.*|-K|--config)$/.test(
        a,
      ),
    );
    return bad ? `curl ${bad}` : null;
  }
  if (name === 'mkdir' || name === 'cp') {
    if (!EVIDENCE) return name;
    const paths = args.filter((a) => !a.startsWith('-'));
    const target = paths.at(-1);
    if (!target) return name;
    const inside = (p) => {
      const r = resolve(p);
      return r === EVIDENCE || r.startsWith(`${EVIDENCE}/`);
    };
    if (name === 'mkdir') return paths.every(inside) ? null : 'mkdir outside the evidence folder';
    return inside(target) && paths.length >= 2 ? null : 'cp outside the evidence folder';
  }
  return READERS.has(name) ? null : name;
}

/** Why a shell command isn't allowed for a check agent, or null when it only reads. */
export function commandProblem(command) {
  const text = String(command ?? '');
  if (/`|\$\(|<\(|>\(/.test(text)) return 'command substitution';
  // Writing to a file: only 2>/dev/null and 2>&1 are fine.
  const stripped = text.replace(/\d?>\s*\/dev\/null/g, '').replace(/\d?>&\d/g, '');
  if (/>/.test(stripped)) return 'writing to a file';
  for (const part of stripped.split(/\|\||&&|[|;&\n]/)) {
    const why = partProblem(part.trim());
    if (why) return why;
  }
  return null;
}

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

function decide(input) {
  const tool = input?.tool_name ?? '';
  if (EDITS.has(tool))
    return 'A Strukt check only reads. Report what should change with strukt_report_check.';
  if (tool === 'Bash') {
    const why = commandProblem(input?.tool_input?.command);
    if (why)
      return `A Strukt check only reads, so this command isn't allowed (${why}). Use commands that only read.`;
  }
  return null;
}

// Run as the hook (not imported by a test). The plugin's folder can have spaces in its path.
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  let raw = '';
  process.stdin.on('data', (d) => (raw += d));
  process.stdin.on('end', () => {
    let input = {};
    try {
      input = JSON.parse(raw);
    } catch {
      // Nothing to read: let it through, Claude's own checks still apply.
    }
    const reason = decide(input);
    if (reason)
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: reason,
          },
        }),
      );
    process.exit(0);
  });
}
