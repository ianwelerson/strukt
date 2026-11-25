/**
 * The one way Strukt asks for an MCP server's secret: the secret's name as its label, one line
 * on why the server needs it, what the MCP Registry says about it when Strukt knows, and that
 * it is kept in the Keychain. Every add, review, renewal and chat card uses it.
 */
import { secretWhy } from '@strukt/shared/browser';
import { Button, Input } from '@strukt/ui-kit';
import { Eye, EyeOff } from 'lucide-react';
import { useId, useState } from 'react';
import f from './mcp.module.css';

export function SecretField({
  name,
  serverName,
  value,
  onChange,
  note,
  repo = false,
  saved = false,
  api = false,
  onEnter,
}: {
  /** The variable or header it fills, like RESEND_API_KEY. */
  name: string;
  /** The server's name, for the line on why: "The Resend server needs…". */
  serverName: string;
  value: string;
  onChange: (value: string) => void;
  /** What the MCP Registry says the secret is. */
  note?: string | undefined;
  /** The server is defined in the repo's .strukt/mcp.json, which only names the secret. */
  repo?: boolean;
  /** A value is in the Keychain already: typing one replaces it. */
  saved?: boolean;
  /** An API source's secret: Strukt sends it with each call, no server reads it. */
  api?: boolean;
  onEnter?: () => void;
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  return (
    <div className={f.secret}>
      <label className={f.secretName} htmlFor={id}>
        {name}
      </label>
      <p className={f.why}>{secretWhy(serverName, name, api ? 'api' : 'server')}</p>
      {note ? <p className={f.note}>From the MCP Registry: {note}</p> : null}
      <div className={f.secretRow}>
        <Input
          id={id}
          type={shown ? 'text' : 'password'}
          autoComplete="off"
          spellCheck={false}
          placeholder={saved ? 'Saved. Paste a new value to replace it' : 'Paste it here'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && value.trim()) onEnter?.();
          }}
        />
        <Button
          size="sm"
          variant="ghost"
          icon={shown ? <EyeOff size={14} /> : <Eye size={14} />}
          aria-label={shown ? `Hide ${name}` : `Show ${name}`}
          aria-pressed={shown}
          onClick={() => setShown(!shown)}
        />
      </div>
      <p className={f.note}>
        {repo
          ? "Kept in your Keychain. The repo only names it. It isn't a project variable."
          : "Kept in your Keychain. It isn't a project variable and never goes in a file."}
      </p>
    </div>
  );
}
