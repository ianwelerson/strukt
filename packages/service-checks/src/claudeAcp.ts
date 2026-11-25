/**
 * The Claude ACP check (D27.10): the generic ACP provider against Claude Code's ACP adapter
 * (`@agentclientprotocol/claude-agent-acp`, Apache-2.0), an agent Strukt knows well. It checks the
 * provider, not a way to run Claude: the adapter is never offered in place of the native Claude
 * provider. Starting it and opening a session spend no tokens. The one turn spends tokens on your
 * Claude login, so it runs only when the run isn't read-only (the owner's go).
 */
import {
  CLAUDE_ACP_COMMAND,
  CLAUDE_ACP_PACKAGE,
  CLAUDE_ACP_VERSION,
  classifyMode,
  claudeAcpProfile,
  createAcpProvider,
  modeFor,
  probeAcpAgent,
  type AcpAgentProfile,
} from '@strukt/provider-acp';
import type { SecretSource } from '@strukt/providers';
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { untilResult } from './claude';
import { makeSpace, scratchRepo, workFolder, type Space } from './space';
import type { ServiceCheck } from './run';

export interface ClaudeAcpCheckOptions {
  secrets: SecretSource;
  /** The PATH the adapter is looked for on. */
  path?: string;
  /** `STRUKT_CHECK_CLAUDE_ACP`: the adapter's command, or its `dist/index.js`. */
  command?: string;
  /** The profile to check (tests pass the replay agent). Default: the adapter's. */
  profile?: AcpAgentProfile;
}

const runnable = (file: string) => {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The adapter's profile from a command you gave or the PATH. Null when it isn't installed. */
export function findClaudeAcp(command: string | undefined, pathVar: string): AcpAgentProfile | null {
  if (command?.trim()) {
    const c = command.trim();
    if (c.endsWith('.js') || c.endsWith('.mjs')) return claudeAcpProfile(process.execPath, [c]);
    return claudeAcpProfile(c);
  }
  for (const dir of pathVar.split(':').filter(Boolean)) {
    const full = path.join(dir, CLAUDE_ACP_COMMAND);
    if (runnable(full)) return claudeAcpProfile(full);
  }
  return null;
}

export function claudeAcpCheck(options: ClaudeAcpCheckOptions): ServiceCheck {
  const word = `harbor-${randomBytes(3).toString('hex')}`;
  let profile: AcpAgentProfile | null = null;
  let folder: Awaited<ReturnType<typeof workFolder>> | undefined;
  let space: Space | undefined;

  return {
    id: 'claude-acp',
    name: 'Claude through ACP',
    async ready() {
      profile = options.profile ?? findClaudeAcp(options.command, options.path ?? process.env.PATH ?? '');
      return profile
        ? null
        : `no ${CLAUDE_ACP_COMMAND} on the PATH. Install ${CLAUDE_ACP_PACKAGE}@${CLAUDE_ACP_VERSION} or set STRUKT_CHECK_CLAUDE_ACP.`;
    },
    steps: [
      {
        name: 'Make a space',
        async run() {
          folder = await workFolder();
          const repo = await scratchRepo(
            folder.dir,
            `# Release check\n\nThe release check word is ${word}.\n`,
          );
          space = await makeSpace(repo, folder.dir, 'strukt-check-claude-acp');
          return `Branch ${space.branch}.`;
        },
      },
      {
        name: 'Start and initialize',
        async run() {
          const r = await probeAcpAgent(profile!, { secrets: options.secrets, cwd: space!.path });
          if (!r.supported)
            throw new Error(`It speaks protocol version ${r.protocolVersion}. Strukt speaks 1.`);
          const methods = r.authMethods.map((m) => m.name).join(', ') || 'none listed';
          return `${r.agent ? `${r.agent.name} ${r.agent.version}` : 'An agent'}, protocol ${r.protocolVersion}. Sign-in methods: ${methods}.`;
        },
      },
      {
        name: 'Open a session',
        async run() {
          const r = await probeAcpAgent(profile!, {
            secrets: options.secrets,
            cwd: space!.path,
            session: true,
          });
          if (!r.session) throw new Error('No session was opened.');
          if (!r.session.signedIn) throw new Error('It needs a sign-in first. Sign in to the Claude CLI.');
          const modes = r.session.modes.map((id) => ({ id, name: id }));
          const ask = modeFor(modes, 'ask');
          if (!ask) throw new Error('It has no mode that asks before tools.');
          const ro = modeFor(modes, 'read-only');
          return `Modes ${r.session.modes.join(', ')}: asks in ${ask.id}${ro && classifyMode(ro) === 'read-only' ? `, read-only in ${ro.id}` : ''}. Models ${r.session.models.join(', ') || 'not listed'}.`;
        },
      },
      {
        name: 'One read-only turn',
        spends: true,
        timeoutMs: 180_000,
        async run() {
          const agent = createAcpProvider({ profile: profile!, secrets: options.secrets });
          const session = agent.startSession({ cwd: space!.path, model: 'haiku', readOnly: true });
          try {
            session.send({ text: 'Read README.md and reply with only the release check word it names.' });
            const events = await untilResult(session.events[Symbol.asyncIterator]());
            const result = events.at(-1);
            if (result?.type !== 'result') throw new Error('The session ended without an answer.');
            if (!result.ok) throw new Error(`The turn ended: ${result.reason}.`);
            const text = events.map((e) => (e.type === 'text' ? e.text : '')).join(' ');
            if (!text.includes(word)) throw new Error('The answer didn’t name the word in README.md.');
            return 'Read README.md through the generic ACP provider.';
          } finally {
            await session.close();
          }
        },
      },
    ],
    async dispose() {
      await folder?.remove();
    },
  };
}
