/**
 * MCP elicitation: a server asks you for input mid-call (a form) or to open a page (a URL).
 * Strukt shows it as question cards through the tool permit, the same cards Claude's own
 * questions use, and turns your answers into the server's reply. Dismissing declines.
 */
import type { ElicitationRequest, ElicitationResult, OnElicitation } from '@anthropic-ai/claude-agent-sdk';
import type { QuestionPrompt, ToolPermit } from '@strukt/providers';

/** Most fields one request may ask, so a server can't flood the Inbox. */
export const MAX_ELICIT_FIELDS = 8;

type Value = string | number | boolean | string[];

interface Field {
  key: string;
  prompt: QuestionPrompt;
  required: boolean;
  /** Your answer as the value the schema asks for, or undefined when it doesn't fit. */
  read: (answer: string) => Value | undefined;
}

const YES = 'Yes';
const NO = 'No';

type Schema = Record<string, unknown>;
const isObject = (v: unknown): v is Schema => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** The choices a schema allows, with the label shown for each. */
function choicesOf(schema: Schema): { value: string; label: string }[] | null {
  if (Array.isArray(schema.enum)) {
    const names = Array.isArray(schema.enumNames) ? schema.enumNames : [];
    return schema.enum.map((v, i) => ({ value: String(v), label: text(names[i]) ?? String(v) }));
  }
  const alts = Array.isArray(schema.oneOf) ? schema.oneOf : Array.isArray(schema.anyOf) ? schema.anyOf : null;
  if (alts?.every((a) => isObject(a) && 'const' in a))
    return (alts as Schema[]).map((a) => ({
      value: String(a.const),
      label: text(a.title) ?? String(a.const),
    }));
  return null;
}

function fieldOf(key: string, schema: Schema, required: boolean, detail: string): Field | null {
  const title = text(schema.title) ?? key;
  const description = text(schema.description);
  const question = description ? `${title}: ${description}` : title;
  const base = { question, detail, external: true };
  if (schema.type === 'boolean')
    return {
      key,
      required,
      prompt: { ...base, options: [{ label: YES }, { label: NO }] },
      read: (a) => (a === YES ? true : a === NO ? false : undefined),
    };
  if (schema.type === 'array') {
    const items = isObject(schema.items) ? choicesOf(schema.items) : null;
    if (!items) return null;
    return {
      key,
      required,
      prompt: { ...base, options: items.map((c) => ({ label: c.label })), multiSelect: true },
      read: (a) => {
        const picked = a.split(/,\s*/).map((l) => items.find((c) => c.label === l)?.value);
        return picked.every((v) => v !== undefined) ? (picked as string[]) : undefined;
      },
    };
  }
  const choices = choicesOf(schema);
  if (choices)
    return {
      key,
      required,
      prompt: { ...base, options: choices.map((c) => ({ label: c.label })) },
      read: (a) => choices.find((c) => c.label === a)?.value,
    };
  if (schema.type === 'number' || schema.type === 'integer')
    return {
      key,
      required,
      prompt: { ...base, options: [] },
      read: (a) => {
        const n = Number(a.trim());
        if (!a.trim() || !Number.isFinite(n)) return undefined;
        return schema.type === 'integer' && !Number.isInteger(n) ? undefined : n;
      },
    };
  if (schema.type === 'string' || schema.type === undefined)
    return { key, required, prompt: { ...base, options: [] }, read: (a) => a };
  return null;
}

/** The questions a request asks, one card each. Null when its form can't be shown as cards. */
export function elicitationQuestions(request: ElicitationRequest): Field[] | null {
  const server = request.displayName ?? request.serverName;
  const detail = [request.title, request.message].filter(Boolean).join('\n');
  if (request.mode === 'url') {
    if (!request.url) return null;
    return [
      {
        key: '',
        required: true,
        prompt: {
          question: `${server} asks you to open a page in your browser`,
          external: true,
          detail: `${detail}\n${request.url}`.trim(),
          options: [{ label: 'I opened it', description: request.url }, { label: 'Decline' }],
        },
        read: (a) => (a === 'I opened it' ? true : undefined),
      },
    ];
  }
  const schema = isObject(request.requestedSchema) ? request.requestedSchema : {};
  const properties = isObject(schema.properties) ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  const entries = Object.entries(properties);
  if (entries.length > MAX_ELICIT_FIELDS) return null;
  const fields: Field[] = [];
  const seen = new Set<string>();
  for (const [key, value] of entries) {
    if (!isObject(value)) return null;
    const field = fieldOf(key, value, required.has(key), `${server}: ${detail}`.trim());
    if (!field) return null;
    // Answers come back keyed by question, so each one must be its own.
    let q = field.prompt.question;
    for (let n = 2; seen.has(q); n++) q = `${field.prompt.question} (${n})`;
    seen.add(q);
    fields.push({ ...field, prompt: { ...field.prompt, question: q } });
  }
  if (!fields.length)
    // Nothing to fill in: a plain go-ahead.
    return [
      {
        key: '',
        required: true,
        prompt: {
          question: `${server} asks you to go on`,
          detail,
          external: true,
          options: [{ label: 'Go on' }, { label: 'Decline' }],
        },
        read: (a) => (a === 'Go on' ? true : undefined),
      },
    ];
  return fields;
}

/** Asks you through the permit and builds the server's reply. */
export async function answerElicitation(
  permit: ToolPermit,
  request: ElicitationRequest,
  signal: AbortSignal,
): Promise<ElicitationResult> {
  const fields = elicitationQuestions(request);
  if (!fields) return { action: 'decline' };
  const answers = await permit.ask(
    fields.map((f) => f.prompt),
    signal,
  );
  if (signal.aborted) return { action: 'cancel' };
  if (!answers) return { action: 'decline' };
  // A URL or a go-ahead: one answer that accepts or not.
  if (fields.length === 1 && fields[0]!.key === '')
    return fields[0]!.read(answers[fields[0]!.prompt.question] ?? '') === true
      ? { action: 'accept' }
      : { action: 'decline' };
  const content: Record<string, Value> = {};
  for (const f of fields) {
    const answer = answers[f.prompt.question] ?? '';
    const value = answer ? f.read(answer) : undefined;
    if (value === undefined) {
      if (f.required) return { action: 'decline' };
      continue;
    }
    content[f.key] = value;
  }
  return { action: 'accept', content };
}

/** The SDK's elicitation callback, routed to the permit's question cards. */
export function elicitationHandler(permit: ToolPermit): OnElicitation {
  return (request, { signal }) => answerElicitation(permit, request, signal);
}
