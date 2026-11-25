import { describe, expect, it } from 'vitest';
import {
  checkQueryInput,
  checkWriteInput,
  engineQuery,
  engineRunner,
  engineWrite,
  isBridgeQuery,
  isBridgeWrite,
  rememberChosenRepo,
  rememberMadeRepo,
  rememberTargetFolder,
} from './engine';

describe('the engine runner (ADR 0024)', () => {
  const resources = '/Applications/Strukt.app/Contents/Resources';
  const helper =
    '/Applications/Strukt.app/Contents/Frameworks/Strukt Engine.app/Contents/MacOS/Strukt Engine';
  it('starts the engine with the helper in a packaged app that has it', () => {
    expect(engineRunner(true, resources, (f) => f === helper)).toBe(helper);
  });
  it('falls back to the app binary as Node without it, and from the sources', () => {
    expect(engineRunner(true, resources, () => false)).toBeUndefined();
    expect(engineRunner(false, resources, () => true)).toBeUndefined();
  });
});

describe('engine bridge', () => {
  it('allows only the listed read-only procedures', () => {
    expect(isBridgeQuery('spaces.list')).toBe(true);
    expect(isBridgeQuery('daemon.stop')).toBe(false);
    expect(isBridgeQuery('settings.set')).toBe(false);
    expect(isBridgeQuery({ toString: () => 'spaces.list' })).toBe(false);
  });

  it('refuses anything else before touching the daemon', async () => {
    await expect(engineQuery('daemon.stop', undefined)).rejects.toThrow(/not available/);
    await expect(engineQuery('__proto__.constructor', undefined)).rejects.toThrow(/not available/);
  });

  it('lets a new chapter carry notes and to-dos, as the window sends it', () => {
    const input = { spaceId: 's1', handover: 'Next: tests.', carryNotes: false, carryTodos: true };
    expect(checkWriteInput('chapters.start', input)).toEqual(input);
    expect(() => checkWriteInput('chapters.start', { ...input, title: 'x'.repeat(121) })).toThrow(
      /not valid/,
    );
  });

  it('says when the engine is not connected', async () => {
    await expect(engineQuery('spaces.list', {})).rejects.toThrow(/Not connected/);
  });

  it('allows only the listed writes, with exactly their input', async () => {
    expect(isBridgeWrite('ai.send')).toBe(true);
    expect(isBridgeWrite('daemon.stop')).toBe(false);
    expect(isBridgeWrite('setup.findRepos')).toBe(false);
    expect(isBridgeWrite('engine.pauseAll')).toBe(false);
    // Settings change only the keys Settings shows, with plain values, at a named level.
    expect(
      checkWriteInput('settings.set', {
        key: 'ai.planFirst',
        value: true,
        scope: { scope: 'project', id: 'p1' },
      }),
    ).toEqual({
      key: 'ai.planFirst',
      value: true,
      scope: { scope: 'project', id: 'p1' },
    });
    for (const input of [
      { key: 'travel.lowBandwidth', value: true },
      { key: 'setup.completedAt', value: 1 },
      { key: 'ai.planFirst', value: { a: 1 } },
      { key: 'ai.planFirst', value: true, scope: { scope: 'space' } },
    ])
      expect(() => checkWriteInput('settings.set', input), JSON.stringify(input)).toThrow(/not valid/);
    expect(() =>
      checkWriteInput('settings.promote', { key: 'ai.effort', from: { scope: 'global' }, to: 'app' }),
    ).toThrow(/not valid/);
    expect(() => checkWriteInput('setup.saveAiKey', { key: 'hello' })).toThrow(/not valid/);
    expect(() => checkWriteInput('mcp.importFound', { picks: [{ source: 'vscode', name: 'x' }] })).toThrow(
      /not valid/,
    );
    await expect(engineWrite('daemon.stop', {})).rejects.toThrow(/not available/);
    expect(checkWriteInput('ai.send', { spaceId: 'spc_1', text: 'hi', now: true })).toEqual({
      spaceId: 'spc_1',
      text: 'hi',
      now: true,
    });
    // Priority and pacing (ADR 0038).
    expect(checkWriteInput('spaces.setPriority', { spaceId: 's', priority: true })).toEqual({
      spaceId: 's',
      priority: true,
    });
    expect(checkWriteInput('governor.setPacing', { on: false })).toEqual({ on: false });
    expect(checkWriteInput('ai.setModel', { spaceId: 's', model: 'claude-opus-5-5' })).toEqual({
      spaceId: 's',
      model: 'claude-opus-5-5',
    });
    for (const [path, input] of [
      ['ai.send', { spaceId: 's' }],
      ['ai.send', { spaceId: 's', text: '' }],
      ['ai.send', { spaceId: 's', text: 'hi', extra: 1 }],
      ['ai.send', { spaceId: '../x', text: 'hi' }],
      ['ai.send', 'text'],
      ['ai.send', null],
      ['ai.setModel', { spaceId: 's', model: 'm', effort: 'huge' }],
      ['spaces.setMode', { spaceId: 's', mode: 'terminal' }],
      ['spaces.setPriority', { spaceId: 's', priority: 'yes' }],
      ['governor.setPacing', { on: 1 }],
      ['governor.setPacing', { on: false, now: true }],
      ['ai.stop', { spaceId: 1 }],
    ] as const) {
      expect(() => checkWriteInput(path, input), JSON.stringify(input)).toThrow(/not valid/);
    }
    expect(checkWriteInput('chapters.start', { spaceId: 's', handover: '- state' })).toEqual({
      spaceId: 's',
      handover: '- state',
    });
    expect(() => checkWriteInput('chapters.start', { spaceId: 's', title: '', handover: 'h' })).toThrow();
    expect(() => checkWriteInput('chapters.ask', { chapterId: 'c' })).toThrow();
    // D5.7: attachments come from the attachments folder only; files come as base64.
    expect(
      checkWriteInput('ai.send', {
        spaceId: 's',
        text: 'hi',
        attachments: ['.strukt/local/attachments/a.png'],
        mentions: ['spc_2'],
      }),
    ).toMatchObject({ attachments: ['.strukt/local/attachments/a.png'] });
    expect(() =>
      checkWriteInput('ai.send', { spaceId: 's', text: 'hi', attachments: ['../../etc/passwd'] }),
    ).toThrow();
    expect(() =>
      checkWriteInput('ai.send', { spaceId: 's', text: 'hi', attachments: ['.strukt/local/attachments/..'] }),
    ).toThrow();
    // D18.1: committing .strukt/ only after you confirmed, and only paths inside it.
    expect(
      checkWriteInput('repoConfig.commit', {
        projectId: 'p1',
        message: 'chore(strukt): share',
        to: 'branch',
        branch: 'strukt/config',
        paths: ['project.json', 'apps/web.json'],
        confirmed: true,
      }),
    ).toMatchObject({ paths: ['project.json', 'apps/web.json'] });
    for (const bad of [['../x'], ['/etc/passwd'], ['local/brief.md'], ['a//b']])
      expect(() =>
        checkWriteInput('repoConfig.commit', { projectId: 'p1', message: 'm', paths: bad, confirmed: true }),
      ).toThrow();
    expect(() => checkWriteInput('repoConfig.commit', { projectId: 'p1', message: 'm' })).toThrow();
    expect(() => checkQueryInput('repoConfig.diff', { projectId: 'p1', path: '../secret' })).toThrow();
    expect(checkWriteInput('ai.attach', { spaceId: 's', name: 'a.png', data: 'aGk=' })).toBeTruthy();
    expect(() =>
      checkWriteInput('ai.attach', { spaceId: 's', name: 'a.png', data: 'not base64!' }),
    ).toThrow();
    expect(checkWriteInput('askTabs.ask', { tabId: 'atb_1', text: 'Why?', anyway: true })).toBeTruthy();
    expect(() => checkWriteInput('askTabs.ask', { tabId: 'atb_1' })).toThrow();
    expect(checkWriteInput('spaces.message', { toSpaceId: 's2', text: 'Rebase.' })).toBeTruthy();
    expect(() => checkWriteInput('spaces.message', { toSpaceId: 's2', text: '' })).toThrow();
    expect(checkWriteInput('inbox.answer', { cardId: 'card_1', allow: true, always: true })).toMatchObject({
      always: true,
    });
    expect(checkWriteInput('inbox.answer', { cardId: 'card_1', allow: true })).toEqual({
      cardId: 'card_1',
      allow: true,
    });
    expect(checkWriteInput('inbox.answer', { cardId: 'card_1', choice: 2 })).toEqual({
      cardId: 'card_1',
      choice: 2,
    });
    expect(() => checkWriteInput('inbox.answer', { cardId: 'card_1', choice: -1 })).toThrow();
    expect(() => checkWriteInput('inbox.answer', { cardId: 'card_1', choice: 1.5 })).toThrow();
    expect(() => checkWriteInput('inbox.answer', { cardId: 'card_1', allow: 'yes' })).toThrow();
    expect(() => checkWriteInput('inbox.dismiss', { cardId: '../x' })).toThrow();
    await expect(engineWrite('ai.stop', { spaceId: 's' })).rejects.toThrow(/Not connected/);
    // Keeping the editor server running takes no input at all.
    const server = {
      displayName: 'Jira',
      config: { transport: 'stdio', command: 'npx', args: ['-y', 'jira-mcp'], secretEnv: ['JIRA_API_TOKEN'] },
      secrets: { JIRA_API_TOKEN: 'tok' },
      confirmed: true,
    };
    expect(checkWriteInput('mcp.add', server)).toEqual(server);
    // Adding a server always needs your confirmation, and only a plain program name or https URL.
    expect(() => checkWriteInput('mcp.add', { ...server, confirmed: false })).toThrow(/not valid/);
    expect(() =>
      checkWriteInput('mcp.add', { ...server, config: { transport: 'stdio', command: 'sh -c "x"' } }),
    ).toThrow(/not valid/);
    expect(() =>
      checkWriteInput('mcp.add', { ...server, config: { transport: 'http', url: 'file:///etc' } }),
    ).toThrow(/not valid/);
    // MCP secrets take the Keychain store's shape: a long token with spaces, never a line break.
    const longToken = `Bearer ${'j'.repeat(1500)}`;
    expect(
      checkWriteInput('mcp.setSecret', { id: 'jira', name: 'JIRA_API_TOKEN', value: longToken }),
    ).toBeTruthy();
    expect(() =>
      checkWriteInput('mcp.setSecret', { id: 'jira', name: 'JIRA_API_TOKEN', value: 'a\nb' }),
    ).toThrow(/not valid/);
    expect(() =>
      checkWriteInput('mcp.add', { ...server, secrets: { JIRA_API_TOKEN: 'é'.repeat(10) } }),
    ).toThrow(/not valid/);
    expect(() => checkWriteInput('mcp.setEnabled', { id: 'Jira', enabled: true })).toThrow(/not valid/);
    expect(checkWriteInput('editor.touch', {})).toEqual({});
    expect(checkWriteInput('editor.touch', undefined)).toEqual({});
    expect(() => checkWriteInput('editor.touch', { force: true })).toThrow(/not valid/);
    expect(checkWriteInput('editor.warm', {})).toEqual({});
    expect(() => checkWriteInput('editor.warm', { port: 1 })).toThrow(/not valid/);
    // The import names extensions by id only; nothing path-like gets through.
    expect(
      checkWriteInput('editor.import', { extensions: ['dbaeumer.vscode-eslint'], settings: false }),
    ).toEqual({ extensions: ['dbaeumer.vscode-eslint'], settings: false });
    expect(() => checkWriteInput('editor.import', { extensions: ['../../x'] })).toThrow(/not valid/);
    expect(() => checkWriteInput('editor.import', { from: '/tmp' })).toThrow(/not valid/);
    expect(checkWriteInput('editor.saveUserData', { file: 'settings', content: '{}' })).toEqual({
      file: 'settings',
      content: '{}',
    });
    expect(() => checkWriteInput('editor.saveUserData', { file: 'tasks', content: '{}' })).toThrow();
  });

  it('checks Work, queue and integration writes field by field', () => {
    expect(
      checkWriteInput('queue.addItem', {
        workItemId: 'linear:HBR-12',
        dependsOn: [{ itemId: 'que_1', policy: 'merged' }],
        mode: 'ai',
      }),
    ).toEqual({
      workItemId: 'linear:HBR-12',
      dependsOn: [{ itemId: 'que_1', policy: 'merged' }],
      mode: 'ai',
    });
    expect(checkWriteInput('queue.move', { itemId: 'que_1', toIndex: 0 })).toEqual({
      itemId: 'que_1',
      toIndex: 0,
    });
    expect(
      checkWriteInput('integrations.connect', { providerId: 'linear', secret: 'lin_api_12345678' }),
    ).toEqual({
      providerId: 'linear',
      secret: 'lin_api_12345678',
    });
    for (const [path, input] of [
      ['queue.addItem', { workItemId: '../etc' }],
      ['queue.addItem', { workItemId: 'linear:HBR-1', dependsOn: [{ itemId: 'x', policy: 'soon' }] }],
      ['queue.move', { itemId: 'q', toIndex: -1 }],
      ['queue.update', { itemId: 'q', status: 'started' }],
      ['integrations.connect', { providerId: 'linear', secret: 'short' }],
      ['integrations.connect', { providerId: 'linear', secret: 'has a space in it' }],
      ['features.set', { id: 'everything', on: false }],
      ['work.moveStatus', { workItemId: 'linear:HBR-1' }],
    ] as const) {
      expect(() => checkWriteInput(path, input), JSON.stringify(input)).toThrow(/not valid/);
    }
  });

  it('adds a repo the engine cloned or made, and checks clone and starter input', () => {
    expect(() => checkWriteInput('projects.add', { repoPath: '/Users/me/code/lab' })).toThrow(/not valid/);
    // A job still running, or one that failed, names no repo.
    rememberMadeRepo({ state: 'failed', inspection: { root: '/Users/me/code/lab' } });
    expect(() => checkWriteInput('projects.add', { repoPath: '/Users/me/code/lab' })).toThrow(/not valid/);
    rememberMadeRepo({ state: 'done', inspection: { root: '/Users/me/code/lab' } });
    expect(checkWriteInput('projects.add', { repoPath: '/Users/me/code/lab' })).toEqual({
      repoPath: '/Users/me/code/lab',
    });
    rememberMadeRepo({ root: '/Users/me/code/site', detection: {} });
    expect(checkWriteInput('projects.add', { repoPath: '/Users/me/code/site' })).toBeTruthy();

    expect(checkWriteInput('projects.clone', { repo: 'acme/web', folderName: 'web-2' })).toEqual({
      repo: 'acme/web',
      folderName: 'web-2',
    });
    expect(() => checkWriteInput('projects.clone', { repo: 'acme/web', folderName: '../up' })).toThrow(
      /not valid/,
    );
    expect(
      checkWriteInput('projects.createFromStarter', {
        starter: 'next',
        name: 'lab',
        answers: { typescript: true, template: 'blog' },
        packageManager: 'pnpm',
      }),
    ).toBeTruthy();
    for (const input of [
      { starter: 'next', name: 'Lab Site' },
      { starter: 'next', name: 'lab', packageManager: 'brew' },
      { starter: 'next', name: 'lab', answers: { x: { nested: true } } },
    ])
      expect(() => checkWriteInput('projects.createFromStarter', input), JSON.stringify(input)).toThrow(
        /not valid/,
      );
    expect(() => checkWriteInput('projects.stopJob', { jobId: '../x' })).toThrow(/not valid/);
    expect(
      checkWriteInput('projects.publish', { projectId: 'prj_1', repo: 'me/lab', create: { private: true } }),
    ).toBeTruthy();
    expect(() =>
      checkWriteInput('projects.publish', { projectId: 'prj_1', repo: 'me/lab', create: { private: 'yes' } }),
    ).toThrow(/not valid/);
  });

  it('clones and creates only in a folder you picked or one of your project folders', () => {
    for (const [path, input] of [
      ['projects.clone', { repo: 'acme/web', folder: '/Users/me/Side' }],
      ['projects.createFromStarter', { starter: 'next', name: 'lab', folder: '/Users/me/Side' }],
      ['projects.adoptFolder', { name: 'lab', folder: '/Users/me/Side' }],
    ] as const)
      expect(() => checkWriteInput(path, input), path).toThrow(/not valid/);
    rememberTargetFolder('/Users/me/Side');
    expect(checkWriteInput('projects.clone', { repo: 'acme/web', folder: '/Users/me/Side' })).toEqual({
      repo: 'acme/web',
      folder: '/Users/me/Side',
    });
    expect(
      checkWriteInput('projects.createFromStarter', {
        starter: 'next',
        name: 'lab',
        folder: '/Users/me/Side',
      }),
    ).toBeTruthy();
    expect(checkWriteInput('projects.adoptFolder', { name: 'lab', folder: '/Users/me/Side' })).toBeTruthy();
    // Removing a folder only stops looking in it.
    expect(checkWriteInput('setup.removeProjectFolder', { folder: '/Users/me/Side' })).toEqual({
      folder: '/Users/me/Side',
    });
    expect(() => checkWriteInput('setup.removeProjectFolder', {})).toThrow(/not valid/);
  });

  it('only adds a repo you picked in the folder dialog', () => {
    const picks = [{ appPath: 'apps/web', name: 'web', commands: { run: 'pnpm dev', setup: '' } }];
    expect(() => checkWriteInput('projects.add', { repoPath: '/Users/me/code/harbor' })).toThrow(/not valid/);
    rememberChosenRepo('/Users/me/code/harbor');
    expect(checkWriteInput('projects.add', { repoPath: '/Users/me/code/harbor', projects: picks })).toEqual({
      repoPath: '/Users/me/code/harbor',
      projects: picks,
    });
    for (const projects of [
      [{ appPath: 'apps/web', name: 'web', extra: true }],
      [{ appPath: 'apps/web', name: '' }],
      [{ appPath: 'apps/web', name: 'web', commands: { deploy: 'x' } }],
      'apps/web',
    ]) {
      expect(() => checkWriteInput('projects.add', { repoPath: '/Users/me/code/harbor', projects })).toThrow(
        /not valid/,
      );
    }
    expect(() =>
      checkWriteInput('projects.update', { projectId: 'prj_1', filesToCopy: ['.env', 3] }),
    ).toThrow(/not valid/);
  });

  it('checks the governor reads and the slots write', async () => {
    expect(checkQueryInput('governor.status', undefined)).toBeUndefined();
    expect(() => checkQueryInput('governor.status', { all: true })).toThrow(/not valid/);
    // Reads that take no input accept an empty object too (Settings › Connections sends `{}`).
    expect(checkQueryInput('claudeAccounts.list', {})).toBeUndefined();
    expect(checkQueryInput('ai.providers', {})).toBeUndefined();
    expect(checkQueryInput('budgets.status', {})).toEqual({});
    expect(() => checkQueryInput('claudeAccounts.list', [])).toThrow(/not valid/);
    expect(() => checkQueryInput('claudeAccounts.list', 'x')).toThrow(/not valid/);
    expect(checkQueryInput('governor.timeline', { window: '6h' })).toEqual({ window: '6h' });
    for (const input of [{ window: '2d' }, { window: '1h', extra: 1 }, undefined, '1h'])
      expect(() => checkQueryInput('governor.timeline', input), JSON.stringify(input)).toThrow(/not valid/);
    await expect(engineQuery('governor.timeline', { window: 'forever' })).rejects.toThrow(/not valid/);
    expect(checkQueryInput('spaces.list', { projectId: 'p' })).toEqual({ projectId: 'p' });

    expect(checkWriteInput('governor.setSlots', { mode: 'fixed', fixed: 3, paused: false })).toEqual({
      mode: 'fixed',
      fixed: 3,
      paused: false,
    });
    for (const input of [{ ceiling: 0 }, { fixed: 17 }, { fixed: 2.5 }, { mode: 'turbo' }, { paused: 'yes' }])
      expect(() => checkWriteInput('governor.setSlots', input), JSON.stringify(input)).toThrow(/not valid/);
  });

  it('checks the workflow, review and PR writes', () => {
    expect(checkWriteInput('prs.open', { spaceId: 's', title: 'T', body: '', runChecks: true })).toEqual({
      spaceId: 's',
      title: 'T',
      body: '',
      runChecks: true,
    });
    expect(checkWriteInput('prs.open', { spaceId: 's', title: 'T', body: '', base: 'release/2.0' })).toEqual({
      spaceId: 's',
      title: 'T',
      body: '',
      base: 'release/2.0',
    });
    expect(checkWriteInput('reviews.send', { spaceId: 's', findingIds: ['F1', 'F12'] })).toEqual({
      spaceId: 's',
      findingIds: ['F1', 'F12'],
    });
    expect(checkWriteInput('prs.markReady', { spaceId: 's' })).toEqual({ spaceId: 's' });
    expect(checkWriteInput('settings.setPr', { key: 'prs.watch', value: 'everything' })).toEqual({
      key: 'prs.watch',
      value: 'everything',
    });
    // Verification settings, for everything or one project; the engine's parsers check the text.
    expect(
      checkWriteInput('settings.setPr', { key: 'verify.sizes', value: '375×812, 1280x800', projectId: 'p1' }),
    ).toEqual({ key: 'verify.sizes', value: '375×812, 1280x800', projectId: 'p1' });
    expect(checkWriteInput('verify.confirm', { spaceId: 's', requirement: 'visual_match' })).toEqual({
      spaceId: 's',
      requirement: 'visual_match',
    });
    expect(
      checkWriteInput('references.add', {
        projectId: 'p1',
        kind: 'site',
        name: 'Prototype',
        src: 'https://design.example/proto',
        role: 'source',
        envs: { env_1: { off: true } },
      }),
    ).toMatchObject({ kind: 'site', envs: { env_1: { off: true } } });
    for (const [path, input] of [
      ['settings.setPr', { key: 'verify.sizes', value: '375 by 812' }],
      ['settings.setPr', { key: 'verify.flow', value: 'jump #x' }],
      ['settings.setPr', { key: 'verify.realDataRequests', value: 'POST api/x' }],
      ['settings.setPr', { key: 'verify.paths', value: 'pricing' }],
      ['settings.setPr', { key: 'verify.tolerance', value: 101 }],
      ['verify.confirm', { spaceId: 's', requirement: 'review' }],
      ['references.add', { projectId: 'p1', kind: 'figma', name: 'x', src: 'y' }],
      ['references.update', { referenceId: 'r', envs: { env_1: { off: 'yes' } } }],
    ] as const)
      expect(() => checkWriteInput(path, input), `${path} ${JSON.stringify(input)}`).toThrow(/not valid/);
    for (const input of [
      { key: 'prs.watch', value: 'loud' },
      { key: 'memory.startAt', value: 50 },
      { key: 'prs.openDraft', value: 'yes' },
      { key: 'prs.ciWaitMinutes', value: 0 },
      { key: 'prs.oneCommit', value: true, scope: { scope: 'global' } },
    ])
      expect(() => checkWriteInput('settings.setPr', input), JSON.stringify(input)).toThrow(/not valid/);
    for (const [path, input] of [
      ['prs.open', { spaceId: 's', title: '', body: 'b' }],
      ['prs.open', { spaceId: 's', title: 't', body: 'b', draft: false }],
      ['prs.open', { spaceId: 's', title: 't', body: 'b', base: '--upload-pack=x' }],
      ['reviews.dismiss', { reviewId: 'r', findingId: 'X1' }],
      ['workflows.approve', { spaceId: 's', requirement: 'review' }],
      ['prs.sendIssue', { spaceId: 's', kind: 'merge' }],
      ['prs.markReady', { spaceId: 's', approve: true }],
    ] as const)
      expect(() => checkWriteInput(path, input), JSON.stringify(input)).toThrow(/not valid/);
  });

  it('checks the Code Review reads and writes, and posts only with a confirm', () => {
    expect(checkQueryInput('home.timeline', { chapterId: 'hch_1', after: 4 })).toEqual({
      chapterId: 'hch_1',
      after: 4,
    });
    expect(() => checkQueryInput('home.timeline', { chapterId: '../x' })).toThrow();
    expect(
      checkWriteInput('home.confirm', { actionId: 'hac_1', start: 'queue', edits: { stackedOn: null } }),
    ).toEqual({
      actionId: 'hac_1',
      start: 'queue',
      edits: { stackedOn: null },
    });
    expect(() => checkWriteInput('home.confirm', { actionId: 'hac_1', start: 'merge' })).toThrow();
    expect(() => checkWriteInput('home.remember', { group: 'secrets', text: 'x' })).toThrow();
    expect(checkWriteInput('settings.setHome', { key: 'home.briefAt', value: '08:30' })).toEqual({
      key: 'home.briefAt',
      value: '08:30',
    });
    expect(() => checkWriteInput('settings.setHome', { key: 'home.briefAt', value: '8am' })).toThrow();
    expect(() => checkWriteInput('settings.setHome', { key: 'ai.model', value: 'x' })).toThrow();
    expect(checkQueryInput('codeReview.list', {})).toEqual({});
    expect(checkQueryInput('codeReview.fileDiff', { codeReviewId: 'crv_1', path: 'src/a.ts' })).toEqual({
      codeReviewId: 'crv_1',
      path: 'src/a.ts',
    });
    for (const path of ['../etc/passwd', '/etc/passwd', 'a/../../b', ''])
      expect(() => checkQueryInput('codeReview.fileDiff', { codeReviewId: 'crv_1', path }), path).toThrow(
        /not valid/,
      );
    expect(
      checkWriteInput('codeReview.post', { codeReviewId: 'crv_1', event: 'approve', confirmed: true }),
    ).toEqual({ codeReviewId: 'crv_1', event: 'approve', confirmed: true });
    expect(
      checkWriteInput('codeReview.addComment', {
        codeReviewId: 'crv_1',
        path: 'a.ts',
        line: 3,
        side: 'old',
        body: 'Why?',
      }),
    ).toMatchObject({ line: 3, side: 'old' });
    expect(
      checkWriteInput('codeReview.ask', {
        codeReviewId: 'crv_1',
        text: 'Why?',
        quote: { path: 'a.ts', from: 1, to: 2, text: '+x' },
      }),
    ).toMatchObject({ quote: { path: 'a.ts' } });
    expect(checkWriteInput('settings.setReview', { key: 'review.preReview', value: true })).toEqual({
      key: 'review.preReview',
      value: true,
    });
    for (const [path, input] of [
      ['codeReview.post', { codeReviewId: 'crv_1', event: 'approve' }],
      ['codeReview.post', { codeReviewId: 'crv_1', event: 'approve', confirmed: 'yes' }],
      ['codeReview.post', { codeReviewId: 'crv_1', event: 'merge', confirmed: true }],
      ['codeReview.addComment', { codeReviewId: 'crv_1', path: 'a.ts', line: 0, body: 'x' }],
      ['codeReview.addByLink', { url: 'file:///etc/passwd' }],
      [
        'codeReview.attachImage',
        { codeReviewId: 'c', name: '../x.png', contentType: 'image/png', data: 'AAAA' },
      ],
      [
        'codeReview.attachImage',
        { codeReviewId: 'c', name: 'x.svg', contentType: 'image/svg+xml', data: 'AAAA' },
      ],
      ['settings.setReview', { key: 'review.checkoutRoot', value: '/tmp' }],
      ['settings.setReview', { key: 'review.runTests', value: 'always' }],
    ] as const)
      expect(() => checkWriteInput(path, input), JSON.stringify(input)).toThrow(/not valid/);
  });

  it('checks the activity reads', () => {
    expect(checkQueryInput('activity.flow', undefined)).toBeUndefined();
    expect(() => checkQueryInput('activity.flow', { window: '1h' })).toThrow(/not valid/);
    expect(checkQueryInput('activity.calls', { spaceId: 'spc_1', limit: 50 })).toEqual({
      spaceId: 'spc_1',
      limit: 50,
    });
    for (const input of [{ spaceId: '../x' }, { limit: -1 }, { since: 'today' }, { all: true }])
      expect(() => checkQueryInput('activity.calls', input), JSON.stringify(input)).toThrow(/not valid/);
  });

  it('checks the time reads and the presence beat', () => {
    expect(checkQueryInput('activity.time', { day: 1_700_000_000_000 })).toEqual({ day: 1_700_000_000_000 });
    expect(checkQueryInput('activity.timeRange', { days: 30 })).toEqual({ days: 30 });
    expect(checkQueryInput('activity.usage', { period: 'week' })).toEqual({ period: 'week' });
    for (const [path, input] of [
      ['activity.time', { day: 'today' }],
      ['activity.timeRange', { days: 9 }],
      ['activity.usage', { period: 'year' }],
    ] as const)
      expect(() => checkQueryInput(path, input), JSON.stringify(input)).toThrow(/not valid/);
    expect(checkWriteInput('presence.beat', { spaceId: 'spc_1' })).toEqual({ spaceId: 'spc_1' });
    expect(checkWriteInput('presence.beat', { spaceId: null })).toEqual({ spaceId: null });
    // The window can't claim you are at the Mac; only the main process reads idle time.
    expect(() => checkWriteInput('presence.beat', { spaceId: 's', idleMs: 0 })).toThrow(/not valid/);
  });
});
