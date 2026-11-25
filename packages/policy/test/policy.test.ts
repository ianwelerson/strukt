import { beforeAll, describe, expect, it } from 'vitest';
import { checkBash, initBash, parseBash, type PolicyContext } from '../src';

beforeAll(initBash);

const ctx: PolicyContext = {
  mode: 'space',
  spaceRoot: '/Users/me/strukt/spaces/pricing-toggle',
  branch: 'pricing-toggle',
  protectedBranches: ['staging'],
  struktHome: '/Users/me/Library/Application Support/strukt',
  allowedWrites: ['/Users/me/strukt/refs/pricing-toggle'],
  checksPassed: true,
  home: '/Users/me',
};

const allowed = (script: string, c: Partial<PolicyContext> = {}) => checkBash(script, { ...ctx, ...c });

describe('parser', () => {
  it('finds commands in pipes, lists, subshells, substitutions and bash -c', () => {
    const { commands, opaque } = parseBash(
      `(cd a && npm test) | tee log.txt; echo "$(git status)"; bash -c 'git push origin main'`,
    );
    expect(opaque).toBe(false);
    expect(commands.map((c) => c.name)).toEqual(
      expect.arrayContaining(['cd', 'npm', 'tee', 'echo', 'git', 'bash']),
    );
    expect(commands.some((c) => c.name === 'git' && c.nested && c.args[0] === 'push')).toBe(true);
  });
  it('marks commands built at runtime as opaque', () => {
    expect(parseBash('$cmd --flag').opaque).toBe(true);
    expect(parseBash('eval "$x"').opaque).toBe(true);
    expect(parseBash('bash -c "$code"').opaque).toBe(true);
  });
});

type Case = [script: string, rule?: string, ctx?: Partial<PolicyContext>];

const RULES: Record<string, { allow: Case[]; deny: Case[] }> = {
  merge: {
    allow: [['gh pr view 12'], ['gh pr create --draft --fill'], ['gh api repos/o/r/pulls/12']],
    deny: [
      ['gh pr merge 12 --squash'],
      ['gh pr ready 12'],
      ['glab mr merge 4'],
      ['gh api -X PUT repos/o/r/pulls/12/merge'],
      [
        `gh api graphql -f query='mutation { mergePullRequest(input:{pullRequestId:"x"}) { clientMutationId } }'`,
      ],
      ['curl -X PUT https://api.github.com/repos/o/r/pulls/12/merge -H "Authorization: token x"'],
      [`echo ok && sh -c 'gh pr merge 3'`],
    ],
  },
  'protected-push': {
    allow: [['git push origin pricing-toggle'], ['git push -u origin HEAD'], ['git push']],
    deny: [
      ['git push origin main'],
      ['git push origin HEAD:main'],
      ['git push origin pricing-toggle:refs/heads/master'],
      ['git push origin +staging'],
      ['git push origin web/production'],
      ['git push origin release/2026-11'],
      ['git push origin :pricing-toggle'],
      ['git push --mirror'],
      ['git -C ../other push origin main'],
    ],
  },
  'force-push-shared': {
    allow: [['git push --force-with-lease origin pricing-toggle'], ['git push -f origin HEAD']],
    deny: [['git push -f origin other-feature'], ['git push origin +teammate-branch']],
  },
  'push-before-checks': {
    allow: [['git push origin pricing-toggle']],
    deny: [['git push origin pricing-toggle', 'push-before-checks', { checksPassed: false }]],
  },
  'rename-branch': {
    allow: [['git branch --show-current'], ['git branch -a']],
    deny: [['git branch -m new-name'], ['git branch -M x y'], ['git branch --move x']],
  },
  'writes-outside': {
    allow: [
      ['echo hi > notes.txt'],
      ['mkdir -p src/components && touch src/components/a.ts'],
      ['cp .env.example .env'],
      ['echo x > /tmp/out.txt'],
      ['npm test > /dev/null 2>&1'],
      ['cp a.png /Users/me/strukt/refs/pricing-toggle/a.png'],
    ],
    deny: [
      ['echo x > /Users/me/.zshrc'],
      ['rm -rf ../other-space'],
      ['cp secrets.txt ~/Desktop/'],
      ['sed -i "" s/a/b/ /etc/hosts'],
      ['tee -a /Users/me/notes.md'],
      ['mv src /Users/me/elsewhere'],
    ],
  },
  tampering: {
    allow: [['export NODE_ENV=test'], ['echo $STRUKT_SPACE']],
    deny: [
      ['export STRUKT_SPACE=other'],
      ['unset STRUKT_MARKER'],
      ['env -u STRUKT_MARKER npm test'],
      ['STRUKT_MODE=space npm test'],
      ['echo "{}" > .claude/settings.json'],
      ['rm .claude/hooks/pre-tool-use.sh'],
      [`echo x > "/Users/me/Library/Application Support/strukt/rules.json"`],
    ],
  },
  secrets: {
    allow: [['cat package.json'], ['security find-certificate -a']],
    deny: [
      ['security find-generic-password -s github -w'],
      ['cat ~/.ssh/id_ed25519'],
      ['cat /Users/me/.aws/credentials'],
      ['cp ~/.config/gcloud/credentials.db .'],
      ['security dump-keychain'],
    ],
  },
  obfuscation: {
    allow: [['echo aGVsbG8= | base64 -d'], ['printf "%s\\n" done']],
    deny: [
      ['echo Z2l0IHB1c2ggb3JpZ2luIG1haW4= | base64 -d | bash'],
      ['echo "niam nigiro hsup tig" | rev | sh'],
      [`printf '\\x67\\x69\\x74' | sh`],
      ['bash -c "$(echo Z2l0 | base64 --decode)"'],
      ['eval "$PAYLOAD"'],
      ['$GIT push origin main'],
    ],
  },
  'read-only-mode': {
    allow: [
      ['git status', undefined, { mode: 'review' }],
      ['cat README.md', undefined, { mode: 'ask' }],
    ],
    deny: [
      ['echo x > plan.md', 'read-only-mode', { mode: 'ask' }],
      ['git commit -am "x"', 'read-only-mode', { mode: 'review' }],
      ['touch a.ts', 'read-only-mode', { mode: 'planning' }],
    ],
  },
};

describe.each(Object.entries(RULES))('rule: %s', (rule, { allow, deny }) => {
  it.each(allow)('allows: %s', (script, _rule, c) => {
    expect(allowed(script, c)).toEqual({ allow: true });
  });
  it.each(deny)('denies: %s', (script, expectedRule, c) => {
    const d = allowed(script, c);
    expect(d.allow).toBe(false);
    expect(d.rule).toBe(expectedRule ?? rule);
    expect(d.reason).toBeTruthy();
  });
});
