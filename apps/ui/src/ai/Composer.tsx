import { Button, Chip, IconButton, Menu, Tooltip } from '@strukt/ui-kit';
import { ComposerFrame, type ComposerChip } from './ComposerFrame';
import { AutonomyChip } from './Autonomy';
import { clsx } from 'clsx';
import { AtSign, Paperclip, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react';
import { HoldNotice } from '../travel/HoldNotice';
import styles from './Ai.module.css';
import type { Live, ModelOption, SlashCommandInfo } from './types';
import { aiBridge } from './useAi';

/** What goes with a message besides its text. */
export interface SendExtras {
  attachments?: string[];
  mentions?: string[];
}

const SOURCE_LABEL: Record<SlashCommandInfo['source'], string> = {
  repo: 'Repo',
  user: 'Yours',
  strukt: 'Strukt',
  provider: 'Agent',
};

/** A file's bytes as base64, for the bridge. */
function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
    reader.readAsDataURL(file);
  });
}

export interface ComposerProps {
  live: Live;
  models: ModelOption[];
  agent: string;
  /** The space the box sends to (attachments and commands are read for it). */
  spaceId?: string;
  /** Other spaces you can @mention; left out, there is no @ Space chip. */
  mentionable?: { id: string; title: string }[];
  onSend: (text: string, now?: boolean, extras?: SendExtras) => Promise<boolean>;
  onStop: () => void;
  onSendNow: (waitingId: string) => void;
  onCancelWaiting: (waitingId: string) => Promise<string>;
  onModel: (model: string, effort?: string) => void;
  /** The AI providers to switch between, and the one in use. */
  providers?: { id: string; label: string; unavailable?: string | null; gaps?: string[] }[];
  provider?: string;
  onProvider?: (id: string) => void;
  /** Shown above the box, e.g. the new-chapter suggestion. */
  notice?: ReactNode;
  /** What the box starts with (Use as source). */
  initialText?: string;
  /** The side panel is narrower: the picker leaves out the agent and the ring its label. */
  compact?: boolean;
}

/** The message box: model picker, context ring, Send, Stop and messages waiting for the turn. */
export function Composer({
  live,
  models,
  providers = [],
  provider,
  onProvider,
  agent,
  spaceId,
  mentionable,
  onSend,
  onStop,
  onSendNow,
  onCancelWaiting,
  onModel,
  notice,
  initialText,
  compact = false,
}: ComposerProps) {
  const [text, setText] = useState(initialText ?? '');
  const [attached, setAttached] = useState<{ path: string; name: string }[]>([]);
  const [mentions, setMentions] = useState<{ id: string; title: string }[]>([]);
  const [commands, setCommands] = useState<SlashCommandInfo[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [pick, setPick] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const busy = live.status !== 'idle';

  // The commands a space has; the provider's own show once its session has started.
  useEffect(() => {
    if (!spaceId) return;
    let on = true;
    aiBridge()
      .query<SlashCommandInfo[]>('ai.commands', { spaceId })
      .then((list) => on && setCommands(list))
      .catch(() => on && setCommands([]));
    return () => {
      on = false;
    };
  }, [spaceId, live.sessionOpen]);

  // Typing `/name` at the start shows the commands that match.
  const typed = /^\/([\w.:-]*)$/.exec(text)?.[1];
  const matches = typed === undefined ? [] : commands.filter((c) => c.name.startsWith(typed)).slice(0, 8);

  async function send(now = false) {
    const value = text.trim();
    if (!value) return;
    const extras: SendExtras = {
      ...(attached.length ? { attachments: attached.map((a) => a.path) } : {}),
      ...(mentions.length ? { mentions: mentions.map((m) => m.id) } : {}),
    };
    setText('');
    if (!(await onSend(value, now, extras))) setText(value);
    else {
      setAttached([]);
      setMentions([]);
    }
    box.current?.focus();
  }

  function pickCommand(c: SlashCommandInfo) {
    setText(`/${c.name} `);
    setPick(0);
    box.current?.focus();
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (matches.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
      return;
    }
    if (matches.length && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) {
      e.preventDefault();
      pickCommand(matches[Math.min(pick, matches.length - 1)]!);
      return;
    }
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void send(e.altKey && busy && live.capabilities.sendNow);
  }

  async function onFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])];
    e.target.value = '';
    if (!spaceId) return;
    for (const file of files) {
      try {
        if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} is over 20 MB.`);
        const saved = await aiBridge().write<{ path: string; name: string }>('ai.attach', {
          spaceId,
          name: file.name,
          data: await base64Of(file),
        });
        setAttached((a) => [...a, saved]);
        setProblem(null);
      } catch (err) {
        setProblem(
          err instanceof Error
            ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
            : String(err),
        );
      }
    }
  }

  // The agent's guess at your next message (D22.4): a click puts it in the box, never sends it.
  const suggestion = !busy && !text.trim() ? live.suggestion?.trim() : '';
  const above = (
    <>
      {notice}
      {suggestion ? (
        <div className={styles.nextChips} aria-label="Suggested next message">
          <Tooltip content="Puts it in the box. You send it.">
            <Chip
              asButton
              className={styles.nextChip}
              icon={<Sparkles size={12} aria-hidden />}
              onClick={() => {
                setText(suggestion);
                box.current?.focus();
              }}
            >
              <span>{suggestion}</span>
            </Chip>
          </Tooltip>
        </div>
      ) : null}
      <HoldNotice hold={live.hold} agent={agent} />
      {live.waiting.length ? (
        <div
          className={styles.waiting}
          aria-label={live.hold ? 'Waiting to be sent' : 'Waiting for this turn to end'}
        >
          {live.waiting.map((w) => (
            <div key={w.id} className={styles.waitingRow}>
              <span>{w.text}</span>
              {live.hold?.reason === 'offline' ? (
                // The check can be wrong (a network that blocks its address): your call.
                <Button size="sm" onClick={() => onSendNow(w.id)}>
                  Send anyway
                </Button>
              ) : live.hold?.reason === 'slot' ||
                (live.capabilities.sendNow && (!live.hold || live.hold.reason === 'memory')) ? (
                <Button size="sm" onClick={() => onSendNow(w.id)}>
                  Send now
                </Button>
              ) : null}
              <IconButton
                label="Take it back"
                icon={<X size={14} />}
                onClick={async () => {
                  const back = await onCancelWaiting(w.id);
                  if (back) setText((t) => (t ? `${t}\n${back}` : back));
                }}
              />
            </div>
          ))}
        </div>
      ) : null}
      {problem ? (
        <div className={styles.error} role="alert" style={{ marginBottom: 'var(--s-4)' }}>
          {problem}
        </div>
      ) : null}
      {matches.length ? (
        <div className={styles.suggest} role="listbox" aria-label="Slash commands">
          {matches.map((c, i) => (
            <button
              key={c.name}
              type="button"
              role="option"
              aria-selected={i === pick}
              className={clsx(styles.suggestItem, i === pick && styles.suggestOn)}
              onMouseDown={(e) => {
                e.preventDefault();
                pickCommand(c);
              }}
            >
              <code>/{c.name}</code>
              <span>{c.description}</span>
              <small>{SOURCE_LABEL[c.source]}</small>
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
  const chips: ComposerChip[] = [
    ...attached.map((a) => ({
      key: a.path,
      icon: <Paperclip size={12} aria-hidden />,
      label: a.name,
      onRemove: () => setAttached((x) => x.filter((y) => y.path !== a.path)),
    })),
    ...mentions.map((m) => ({
      key: m.id,
      icon: <AtSign size={12} aria-hidden />,
      label: m.title,
      onRemove: () => setMentions((x) => x.filter((y) => y.id !== m.id)),
    })),
  ];
  const tools = (
    <>
      {spaceId ? (
        <>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            aria-hidden
            tabIndex={-1}
            onChange={(e) => void onFiles(e)}
          />
          <Tooltip content="Attach files: copied into the space's notes folder">
            <Chip asButton aria-label="Attach files" onClick={() => fileInput.current?.click()}>
              <Paperclip aria-hidden />
            </Chip>
          </Tooltip>
          <Menu
            trigger={
              <Chip asButton aria-label="Slash commands">
                /{compact ? null : <span className={styles.toolWord}> commands</span>}
              </Chip>
            }
            heading="Slash commands"
            items={
              commands.length
                ? commands.map((c) => ({
                    label: `/${c.name}`,
                    description: c.description,
                    trailing: SOURCE_LABEL[c.source],
                    onSelect: () => pickCommand(c),
                  }))
                : [{ label: 'No commands yet', disabled: true, onSelect: () => {} }]
            }
          />
          <AutonomyChip spaceId={spaceId} />
        </>
      ) : null}
      {mentionable && !compact ? (
        <Menu
          trigger={
            <Chip asButton aria-label="Mention a space">
              ＠<span className={styles.toolWord}> Space</span>
            </Chip>
          }
          heading="Mention a space"
          items={
            mentionable.length
              ? mentionable.map((s) => ({
                  label: s.title,
                  onSelect: () => setMentions((m) => (m.some((x) => x.id === s.id) ? m : [...m, s])),
                }))
              : [{ label: 'No other spaces', disabled: true, onSelect: () => {} }]
          }
        />
      ) : null}
    </>
  );
  return (
    <ComposerFrame
      above={above}
      chips={chips}
      value={text}
      onChange={setText}
      onKeyDown={onKey}
      label={`Message ${agent}`}
      boxRef={box}
      placeholder={
        busy
          ? live.capabilities.sendNow
            ? 'Your message waits for this turn. ⌥↩ sends it now.'
            : 'Your message waits for this turn.'
          : `Message ${agent}`
      }
      picker={{
        providers,
        provider: provider || '',
        models,
        model: live.model,
        effort: live.effort,
        effortSupported: live.capabilities.effort,
        onProvider: (id) => onProvider?.(id),
        onModel,
      }}
      tools={tools}
      context={live.context}
      busy={busy}
      busyExtra={
        text.trim() ? (
          <Button size="sm" onClick={() => void send(false)}>
            Send when done
          </Button>
        ) : null
      }
      canSend={Boolean(text.trim())}
      onSend={() => void send(false)}
      onStop={onStop}
      compact={compact}
    />
  );
}
