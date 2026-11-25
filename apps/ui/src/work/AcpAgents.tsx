/**
 * Local ACP agents in Settings › Connections › Experimental integrations (D26.6): Add an ACP
 * agent (a program you installed, its arguments, a name, its state folder and an optional key),
 * and on each one's card what it runs, Check (it starts and says who it is, no tokens), its
 * terminal sign-ins (D26.5, they run in Terminal outside the sandbox after a confirm) and Remove.
 */
import { Button, Dialog, Field, Input, Label } from '@strukt/ui-kit';
import { useState } from 'react';
import type { AcpCheckView, ExperimentalIntegrationView } from './types';
import m from './Mcp.module.css';

/** What you typed as arguments, as words: spaces split them, quotes keep them together. */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let match = re.exec(text); match; match = re.exec(text))
    out.push(match[1] ?? match[2] ?? match[3] ?? '');
  return out;
}

/** The command line a card shows. */
export const commandLine = (local: NonNullable<ExperimentalIntegrationView['local']>): string =>
  [local.command, ...local.args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(' ');

export interface AddAcpAgentValues {
  name: string;
  command: string;
  args: string[];
  stateDir: string;
  keyEnv?: string;
  key?: string;
}

const ENV = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function AddAcpAgentDialog({
  onClose,
  onAdd,
}: {
  onClose: () => void;
  onAdd: (values: AddAcpAgentValues) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [stateDir, setStateDir] = useState('');
  const [keyEnv, setKeyEnv] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const envBad = keyEnv.trim() !== '' && !ENV.test(keyEnv.trim());
  const keyBad = key.trim() !== '' && (key.trim().length < 8 || keyEnv.trim() === '');
  const ok =
    name.trim().length > 0 &&
    name.trim().length <= 60 &&
    command.trim().length > 0 &&
    stateDir.trim().length > 0 &&
    !envBad &&
    !keyBad;
  const add = async () => {
    if (!ok || busy) return;
    setBusy(true);
    await onAdd({
      name: name.trim(),
      command: command.trim(),
      args: splitArgs(args),
      stateDir: stateDir.trim(),
      ...(keyEnv.trim() ? { keyEnv: keyEnv.trim() } : {}),
      ...(key.trim() ? { key: key.trim() } : {}),
    });
    setBusy(false);
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title="Add an ACP agent"
      description="An agent you installed that speaks the Agent Client Protocol. Strukt runs it under its sandbox. It starts off."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ok || busy} onClick={() => void add()}>
            Add agent
          </Button>
        </>
      }
    >
      <Field label="Name">
        {(ids) => (
          <Input
            id={ids.id}
            placeholder="My agent"
            maxLength={60}
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label="Program" hint="The full path of the agent you installed, or its name on your PATH.">
        {(ids) => (
          <Input
            id={ids.id}
            aria-describedby={ids.describedBy}
            placeholder="/usr/local/bin/my-agent"
            spellCheck={false}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
          />
        )}
      </Field>
      <Field label="Arguments" hint="What starts it in ACP mode. Leave empty when it needs none.">
        {(ids) => (
          <Input
            id={ids.id}
            aria-describedby={ids.describedBy}
            placeholder="acp"
            spellCheck={false}
            value={args}
            onChange={(e) => setArgs(e.target.value)}
          />
        )}
      </Field>
      <Field
        label="State folder"
        hint="Where it keeps its settings and sessions. Its settings stay read-only."
      >
        {(ids) => (
          <Input
            id={ids.id}
            aria-describedby={ids.describedBy}
            placeholder="~/.my-agent"
            spellCheck={false}
            value={stateDir}
            onChange={(e) => setStateDir(e.target.value)}
          />
        )}
      </Field>
      <Field
        label="Key variable"
        hint="Optional. The variable it reads its key from."
        error={envBad ? 'Use letters, digits and _.' : undefined}
      >
        {(ids) => (
          <Input
            id={ids.id}
            aria-describedby={ids.describedBy}
            aria-invalid={ids.invalid}
            placeholder="MY_AGENT_API_KEY"
            spellCheck={false}
            value={keyEnv}
            onChange={(e) => setKeyEnv(e.target.value)}
          />
        )}
      </Field>
      <Field
        label="Key"
        hint="Optional. Saved in the Keychain and given only to this agent."
        error={
          keyBad ? (keyEnv.trim() ? 'This key looks too short.' : 'Name its variable first.') : undefined
        }
      >
        {(ids) => (
          <Input
            id={ids.id}
            aria-describedby={ids.describedBy}
            aria-invalid={ids.invalid}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        )}
      </Field>
    </Dialog>
  );
}

/** A local agent's lines on its card: what it runs, its state folder and key, and its last check. */
export function LocalAgentRows({
  integration: i,
  check,
}: {
  integration: ExperimentalIntegrationView;
  check: AcpCheckView | null;
}) {
  const local = i.local!;
  return (
    <>
      <dt>Runs</dt>
      <dd>
        <code>{commandLine(local)}</code>
      </dd>
      <dt>State folder</dt>
      <dd>
        <code>{local.stateDir}</code>
      </dd>
      {local.keyEnv ? (
        <>
          <dt>Key</dt>
          <dd>
            In the Keychain, given as <code>{local.keyEnv}</code>
          </dd>
        </>
      ) : null}
      {check ? (
        <>
          <dt>Check</dt>
          <dd>
            {check.ok
              ? `Started${check.agent ? `: ${check.agent.name} ${check.agent.version}` : ''}`
              : (check.problem ?? 'It didn’t start.')}
          </dd>
        </>
      ) : null}
      {check?.ok && check.authMethods.length ? (
        <>
          <dt>Signs in with</dt>
          <dd>{check.authMethods.map((a) => a.name).join(', ')}</dd>
        </>
      ) : null}
    </>
  );
}

/** A local agent's buttons: Check and its terminal sign-ins. Remove is in its card's menu. */
export function LocalAgentActions({
  check,
  checking,
  onCheck,
  onSignIn,
}: {
  check: AcpCheckView | null;
  checking: boolean;
  onCheck: () => void;
  onSignIn: (method: AcpCheckView['authMethods'][number]) => void;
}) {
  const terminal = check?.ok ? check.authMethods.filter((a) => a.terminal) : [];
  return (
    <>
      <Button size="sm" disabled={checking} onClick={onCheck}>
        {checking ? 'Checking…' : 'Check'}
      </Button>
      {terminal.map((a) => (
        <Button key={a.id} size="sm" onClick={() => onSignIn(a)}>
          {terminal.length > 1 ? `Sign in: ${a.name}` : 'Sign in'}
        </Button>
      ))}
    </>
  );
}

/** The confirm before a terminal sign-in: it names the command and that it runs outside the sandbox. */
export function SignInDialog({
  integration: i,
  method,
  onClose,
  onConfirm,
}: {
  integration: ExperimentalIntegrationView;
  method: AcpCheckView['authMethods'][number];
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`Sign in to ${i.displayName}?`}
      description="Strukt opens Terminal with the agent’s own sign-in. It runs outside Strukt’s sandbox, and the agent keeps the sign-in in its state folder."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={onConfirm}>
            Open Terminal
          </Button>
        </>
      }
    >
      <div className={m.expConfirm}>
        <Label>Runs</Label>
        <p>
          <code>{i.local ? commandLine(i.local) : i.displayName}</code>
        </p>
        <p>Sign-in: {method.name}</p>
        {method.description ? <p>{method.description}</p> : null}
      </div>
    </Dialog>
  );
}

/** The confirm before Remove. */
export function RemoveAcpDialog({
  integration: i,
  onClose,
  onConfirm,
}: {
  integration: ExperimentalIntegrationView;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={`Remove ${i.displayName}?`}
      description="Strukt turns it off and forgets it and its key. The program and its state folder stay as they are."
      footer={
        <>
          <Button onClick={onClose}>Keep it</Button>
          <Button variant="danger" onClick={onConfirm}>
            Remove {i.displayName}
          </Button>
        </>
      }
    />
  );
}
