import {
  Button,
  CardActions,
  CardDetail,
  Dialog,
  InboxCard,
  Input,
  Meta,
  OptionButton,
} from '@strukt/ui-kit';
import { useState } from 'react';
import type { CardAnswer, InboxCardData } from './types';
import styles from './Ai.module.css';

export interface CardHandlers {
  answer: (cardId: string, answer: CardAnswer) => void;
}

/** How an always-allow rule reads: a command as written, an MCP tool as "tool from server". */
export function ruleLabel(rule: string): string {
  const mcp = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(rule);
  return mcp ? `${mcp[2]} from ${mcp[1]}` : rule;
}

/** A card's small line: what it is ("Question") and where it stands ("needs you"). */
const stateLabel = (card: InboxCardData, kind: string) => (
  <Meta>
    {kind}
    {card.state === 'open' ? 'needs you' : card.autoDecided ? 'decided for you' : 'answered'}
  </Meta>
);

function Question({ card, on }: { card: InboxCardData; on?: CardHandlers }) {
  const [other, setOther] = useState('');
  const [typing, setTyping] = useState(false);
  const open = card.state === 'open' && !!on;
  const chosen = card.answer?.choice;
  return (
    <InboxCard label={stateLabel(card, 'Question')} title={card.title} done={card.state !== 'open'}>
      {card.body ? <p>{card.body}</p> : null}
      {card.options.map((o, i) => (
        <OptionButton
          key={i}
          num={i + 1}
          label={o.label}
          description={i === card.recommended ? (o.description ?? 'Recommended.') : o.description}
          recommended={i === card.recommended}
          {...(card.state === 'open' ? {} : { chosen: chosen === i })}
          disabled={!open}
          onClick={() => on?.answer(card.id, { choice: i })}
        />
      ))}
      {card.state !== 'open' && card.answer?.text ? <p>{card.answer.text}</p> : null}
      {open ? (
        typing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (other.trim()) on.answer(card.id, { text: other.trim() });
            }}
          >
            <CardActions>
              <Input
                autoFocus
                value={other}
                onChange={(e) => setOther(e.target.value)}
                // Esc goes back to the choices, keeping what you typed.
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return;
                  e.stopPropagation();
                  setTyping(false);
                }}
                placeholder="Your answer"
                aria-label="Your answer"
              />
              <Button size="sm" variant="primary" type="submit" disabled={!other.trim()}>
                Send answer
              </Button>
            </CardActions>
          </form>
        ) : (
          <OptionButton
            num={card.options.length + 1}
            label="Something else…"
            description="Type your answer."
            onClick={() => setTyping(true)}
          />
        )
      ) : null}
    </InboxCard>
  );
}

function Approval({ card, on }: { card: InboxCardData; on?: CardHandlers }) {
  const open = card.state === 'open' && !!on;
  // Always allow asks first (Window v3's confirms): it changes what runs without asking.
  const [asking, setAsking] = useState(false);
  const verdict = card.answer?.allow ? (card.answer.always ? 'allowed for good' : 'allowed') : 'not allowed';
  const rule = card.alwaysAllow ?? null;
  return (
    <InboxCard
      label={
        <Meta>
          Approval
          {card.state === 'open' ? 'needs you' : verdict}
        </Meta>
      }
      title={card.title}
      done={card.state !== 'open'}
    >
      {card.detail ? <CardDetail>{card.detail}</CardDetail> : null}
      {/* Once allowed for good, the line saying it isn't on the list would be out of date. */}
      {card.answer?.allow && card.answer.always && rule ? (
        <p>
          <code>{ruleLabel(rule)}</code> now runs without asking in this project.
        </p>
      ) : card.body ? (
        <p>{card.body}</p>
      ) : null}
      {open ? (
        <CardActions>
          <Button size="sm" variant="primary" onClick={() => on.answer(card.id, { allow: true })}>
            Allow once
          </Button>
          {rule ? (
            <Button
              size="sm"
              className={styles.always}
              title="Runs without asking in every space of this project. Remove it in Settings › Project › AI."
              aria-haspopup="dialog"
              onClick={() => setAsking(true)}
            >
              Always allow <code>{ruleLabel(rule)}</code>…
            </Button>
          ) : null}
          {rule ? (
            <Dialog
              open={asking}
              onOpenChange={setAsking}
              title={`Always allow ${ruleLabel(rule)} in this project?`}
              description="It runs without asking in every space of this project, now and later. Remove it in Settings › Project › AI."
              footer={
                <>
                  <Button onClick={() => setAsking(false)}>Cancel</Button>
                  <Button
                    variant="primary"
                    onClick={() => {
                      setAsking(false);
                      on.answer(card.id, { allow: true, always: true });
                    }}
                  >
                    Always allow
                  </Button>
                </>
              }
            />
          ) : null}
          <Button size="sm" onClick={() => on.answer(card.id, { allow: false })}>
            Don’t allow
          </Button>
        </CardActions>
      ) : null}
    </InboxCard>
  );
}

/** Confirmations (open a draft PR, post the hand-off comment) and PR watch cards. */
function Other({ card, on }: { card: InboxCardData; on?: CardHandlers }) {
  const open = card.state === 'open' && !!on;
  const chosen = card.answer?.choice;
  return (
    <InboxCard
      tone={card.kind === 'confirm' ? 'confirm' : 'question'}
      label={
        card.state === 'open'
          ? 'Needs you'
          : chosen !== undefined && card.options[chosen]
            ? `Done: ${card.options[chosen].label}`
            : 'Done'
      }
      title={card.title}
      done={card.state !== 'open'}
    >
      {card.body ? <p style={{ whiteSpace: 'pre-line' }}>{card.body}</p> : null}
      {open && card.options.length ? (
        <CardActions>
          {card.options.map((o, i) => (
            <Button
              key={o.label}
              size="sm"
              variant={i === 0 ? 'primary' : 'default'}
              onClick={() => on.answer(card.id, { choice: i })}
            >
              {o.label}
            </Button>
          ))}
        </CardActions>
      ) : null}
    </InboxCard>
  );
}

/** One Inbox card in a timeline. */
export function InboxCardView({ card, on }: { card: InboxCardData; on?: CardHandlers }) {
  if (card.kind === 'question') return <Question card={card} {...(on ? { on } : {})} />;
  if (card.kind === 'approval') return <Approval card={card} {...(on ? { on } : {})} />;
  return <Other card={card} {...(on ? { on } : {})} />;
}
