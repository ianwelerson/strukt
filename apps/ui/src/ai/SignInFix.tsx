/**
 * Under a chat's latest sign-in error: the way to fix it in place. With the Claude CLI login,
 * Connect Claude (spaces need their own token, ADR 0020). With an API key, the key in Settings.
 */
import { isAgentErrorCode, type AgentErrorCode } from '@strukt/shared/browser';
import { Button, Card } from '@strukt/ui-kit';
import { KeyRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ConnectClaudeRow, useClaudeConnection } from '../setup/ConnectClaude';
import { useUi } from '../store';
import styles from './Ai.module.css';
import type { Entry } from './types';

/**
 * Error text that means Claude didn't accept the sign-in. Only for entries saved before errors
 * carried a code: newer ones say so in `data.code`.
 */
export const isSignInError = (text: string) =>
  /authentication.failed|not logged in|run \/login|invalid (x-)?api.?key|oauth token/i.test(text);

/** Error codes a sign-in fixes: a rejected sign-in, or a CLI Strukt can't drive (Connect Claude runs its own). */
const FIXED_BY_SIGN_IN: readonly AgentErrorCode[] = ['auth', 'cli_version'];

/** Whether an error entry gets the sign-in fix: by its code, or by its text when it has none. */
export function needsSignIn(entry: Pick<Entry, 'kind' | 'text' | 'data'>): boolean {
  if (entry.kind !== 'error') return false;
  const code = entry.data.code;
  if (isAgentErrorCode(code)) return FIXED_BY_SIGN_IN.includes(code);
  return isSignInError(entry.text);
}

export function SignInFix({ code }: { code?: AgentErrorCode } = {}) {
  const [mode, setMode] = useState<'api_key' | 'claude_cli' | null>(null);
  const conn = useClaudeConnection();
  useEffect(() => {
    let on = true;
    window.strukt
      ?.query<Record<string, unknown>>('settings.get', {})
      .then((st) => on && setMode(st['ai.claudeAuth'] === 'claude_cli' ? 'claude_cli' : 'api_key'))
      .catch(() => {});
    return () => {
      on = false;
    };
  }, []);
  if (!mode) return null;
  // A CLI version problem has no API-key side to fix.
  if (code === 'cli_version' && mode !== 'claude_cli') return null;
  if (mode === 'claude_cli')
    return (
      <Card className={styles.signInFix}>
        <ConnectClaudeRow conn={conn} />
        {conn.state?.connected ? <p className={styles.signInNote}>Send your message again.</p> : null}
      </Card>
    );
  return (
    <div className={styles.signInFix}>
      <Button
        size="sm"
        icon={<KeyRound size={14} />}
        onClick={() => {
          useUi.getState().setSettingsSection('connections');
          useUi.getState().go({ view: 'settings' });
        }}
      >
        Check the API key
      </Button>
    </div>
  );
}
