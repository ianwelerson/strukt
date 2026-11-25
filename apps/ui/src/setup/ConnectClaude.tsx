/**
 * Connect Claude (ADR 0020): one approval in your browser gives your spaces a Claude token, so
 * the claude command works inside their sandbox. Used in setup's AI step and wherever a space's
 * chat couldn't sign in.
 */
import type { BridgeWrite } from '@strukt/shared/browser';
import { Button, Input, Spinner } from '@strukt/ui-kit';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorText } from '../home/useHome';
import { Req } from './Onboarding';
import s from './Setup.module.css';

export type ClaudeConnection =
  | { connected: boolean; status: 'idle' | 'done' }
  | { connected: boolean; status: 'waiting' | 'needs_code'; url: string | null }
  | { connected: boolean; status: 'failed'; error: string };

const live = () => Boolean(window.strukt);

/**
 * The connection, checked again every second while a sign-in is under way. `account`: another
 * Claude account (D22.3), whose token goes to its own Keychain entry. Left out, the main one.
 */
export function useClaudeConnection(account?: string) {
  const which = useMemo(() => (account ? { account } : {}), [account]);
  const [state, setState] = useState<ClaudeConnection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!live()) return null;
    try {
      const next = await window.strukt!.query<ClaudeConnection>('setup.claudeConnection', which);
      setState(next);
      return next;
    } catch (e) {
      setError(errorText(e));
      return null;
    }
  }, [which]);
  const working = state?.status === 'waiting' || state?.status === 'needs_code';
  useEffect(() => {
    let on = true;
    window.strukt
      ?.query<ClaudeConnection>('setup.claudeConnection', which)
      .then((v) => on && setState(v))
      .catch((e: unknown) => on && setError(errorText(e)));
    return () => {
      on = false;
    };
  }, [which]);
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => void load(), 1000);
    return () => clearInterval(t);
  }, [working, load]);

  const act = async (path: BridgeWrite, input: Record<string, unknown> = {}) => {
    setError(null);
    try {
      await window.strukt!.write(path, { ...input, ...which });
    } catch (e) {
      setError(errorText(e));
    }
    return load();
  };

  /** Starts the sign-in and waits until it is done (true) or ends without a token (false). */
  const connect = async (): Promise<boolean> => {
    await act('setup.connectClaude');
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      const now = await load();
      if (!now) return false;
      if (now.status === 'done' || (now.status === 'idle' && now.connected)) return true;
      if (now.status === 'failed' || now.status === 'idle') return false;
    }
  };

  return {
    state,
    error,
    working,
    connect,
    sendCode: (code: string) => act('setup.claudeConnectCode', { code }),
    /** The fallback: `claude setup-token` in Terminal, and you paste the token it prints. */
    finishInTerminal: async () => {
      if (working) await act('setup.cancelConnectClaude');
      await window.strukt!.openTerminal('claude-setup-token');
    },
    saveToken: async (token: string): Promise<boolean> => {
      const before = await act('setup.saveClaudeToken', { token });
      return Boolean(before?.connected);
    },
    cancel: () => act('setup.cancelConnectClaude'),
    forget: () => act('setup.disconnectClaude'),
  };
}

/** Pastes a value into the row and sends it: the code from the browser or the token from Terminal. */
function PasteLine({
  label,
  min,
  secret,
  onSend,
  focus,
}: {
  label: string;
  min: number;
  secret?: boolean;
  onSend: (value: string) => void;
  focus?: boolean;
}) {
  const [value, setValue] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus]);
  const ready = value.trim().length >= min;
  const send = () => {
    if (!ready) return;
    onSend(value.trim());
    setValue('');
  };
  return (
    <span className={s.codeRow}>
      <Input
        ref={ref}
        aria-label={label}
        placeholder={label}
        type={secret ? 'password' : 'text'}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') send();
        }}
      />
      <Button size="sm" variant="primary" disabled={!ready} onClick={send}>
        {secret ? 'Save' : 'Send'}
      </Button>
    </span>
  );
}

/**
 * The Spaces row: connected, or what to do, with the sign-in's progress in place. `onConnect`
 * lets a caller run the connection itself (setup's Continue waits for it). When Strukt can't
 * finish the sign-in by itself, "Finish in Terminal" runs the same command there and you paste
 * the token it prints, so a change in the Claude CLI never blocks you.
 */
export function ConnectClaudeRow({
  conn,
  onConnect,
  label = 'Spaces',
  connectedText = 'Connected. Each space signs in to Claude on its own.',
  needText = 'Spaces run in a sandbox and need their own sign-in. You approve it once in your browser.',
  inCard = false,
}: {
  conn: ReturnType<typeof useClaudeConnection>;
  onConnect?: () => void;
  /**
   * On a connection card, whose bottom row has the Connect button: only a sign-in under way or
   * a failed one shows here, without a button of its own.
   */
  inCard?: boolean;
  /** The row's label: Spaces for the main account, the account's name for another one. */
  label?: string;
  connectedText?: string;
  needText?: string;
}) {
  const { state, error, working } = conn;
  const [terminal, setTerminal] = useState(false);
  if (!live()) return null;
  if (!state)
    return inCard ? null : (
      <p className={s.loadingRow}>
        <Spinner /> Checking your spaces’ sign-in…
      </p>
    );
  const url = 'url' in state ? state.url : null;
  const start = onConnect ?? (() => void conn.connect());
  const toTerminal = () => {
    setTerminal(true);
    void conn.finishInTerminal();
  };

  if (state.connected && !working)
    return inCard ? null : <Req state="ok" label={label} detail={connectedText} />;

  if (terminal)
    return (
      <Req
        state="warn"
        label={label}
        detail={
          <>
            Terminal is running <code>claude setup-token</code>. Approve in your browser, then copy the token
            Terminal prints and paste it here.
            {error ? <span className={s.errLine}>{error}</span> : null}
            <PasteLine
              label="Token from Terminal"
              min={20}
              secret
              focus
              onSend={(t) => void conn.saveToken(t)}
            />
          </>
        }
        action={
          <Button size="sm" variant="ghost" onClick={() => setTerminal(false)}>
            Back
          </Button>
        }
      />
    );

  const terminalLink = (
    <button type="button" className={s.linkButton} onClick={toTerminal}>
      Finish in Terminal
    </button>
  );

  if (working)
    return (
      <Req
        state="warn"
        label={label}
        detail={
          <>
            <span className={s.waitLine}>
              {state.status === 'waiting' ? <Spinner /> : null}
              Approve in your browser, then paste the code it shows.
              {url ? (
                <a href={url} target="_blank" rel="noreferrer">
                  Open the sign-in page
                </a>
              ) : null}
            </span>
            <PasteLine
              label="Code from your browser"
              min={4}
              focus={state.status === 'needs_code'}
              onSend={(c) => void conn.sendCode(c)}
            />
            <span className={s.hint}>Stuck? {terminalLink}</span>
          </>
        }
        action={
          <Button size="sm" variant="ghost" onClick={() => void conn.cancel()}>
            Cancel
          </Button>
        }
      />
    );

  const why = state.status === 'failed' ? state.error : error;
  if (inCard && !why) return null;
  return (
    <Req
      state="warn"
      label={label}
      detail={
        why ? (
          <>
            <span className={s.errText}>{why}</span>
            <span className={s.hint}>Or {terminalLink} and paste the token it prints.</span>
          </>
        ) : (
          needText
        )
      }
      action={
        inCard ? undefined : (
          <Button size="sm" variant="primary" onClick={start}>
            {why ? 'Try again' : 'Connect Claude…'}
          </Button>
        )
      }
    />
  );
}
