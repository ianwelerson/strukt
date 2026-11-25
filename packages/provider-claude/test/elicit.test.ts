import type { ElicitationRequest } from '@anthropic-ai/claude-agent-sdk';
import type { QuestionPrompt, ToolPermit } from '@strukt/providers';
import { describe, expect, it } from 'vitest';
import { answerElicitation, elicitationQuestions, MAX_ELICIT_FIELDS } from '../src/elicit';
import { permitOptions } from '../src/permit';

/** A permit whose question cards answer from `pick`, recording what they showed. */
function askingPermit(pick: (q: QuestionPrompt) => string | null): ToolPermit & { shown: QuestionPrompt[] } {
  const shown: QuestionPrompt[] = [];
  return {
    shown,
    check: () => ({ decision: 'allow' }),
    approve: async () => ({ allow: true }),
    ask: async (qs) => {
      shown.push(...qs);
      const out: Record<string, string> = {};
      for (const q of qs) {
        const a = pick(q);
        if (a === null) return null;
        out[q.question] = a;
      }
      return out;
    },
  };
}

const form = (properties: Record<string, unknown>, required: string[] = []): ElicitationRequest => ({
  serverName: 'deploys',
  message: 'Pick where to deploy.',
  mode: 'form',
  requestedSchema: { type: 'object', properties, required },
});

const signal = new AbortController().signal;

describe('MCP elicitation', () => {
  it('is routed to the permit’s question cards by the permission bridge', async () => {
    const permit = askingPermit((q) => q.options[0]?.label ?? 'x');
    const { onElicitation } = permitOptions(permit);
    const result = await onElicitation!(form({ ok: { type: 'boolean', title: 'Go ahead?' } }), {
      signal,
      requestId: 'r1',
    });
    expect(result).toEqual({ action: 'accept', content: { ok: true } });
    expect(permit.shown[0]).toMatchObject({
      question: 'Go ahead?',
      detail: 'deploys: Pick where to deploy.',
    });
  });

  it('asks each field as a card and turns the answers into the values the schema asks for', async () => {
    const request = form(
      {
        target: {
          type: 'string',
          title: 'Target',
          enum: ['stg', 'prd'],
          enumNames: ['Staging', 'Production'],
        },
        replicas: { type: 'integer', title: 'Replicas', description: 'How many to run' },
        note: { type: 'string', title: 'Note' },
        regions: { type: 'array', title: 'Regions', items: { enum: ['eu', 'us'] } },
        dry: { type: 'boolean', title: 'Dry run' },
      },
      ['target', 'replicas'],
    );
    const answers: Record<string, string> = {
      Target: 'Staging',
      'Replicas: How many to run': '3',
      Note: 'first try',
      Regions: 'eu, us',
      'Dry run': 'No',
    };
    const permit = askingPermit((q) => answers[q.question] ?? '');
    expect(await answerElicitation(permit, request, signal)).toEqual({
      action: 'accept',
      content: { target: 'stg', replicas: 3, note: 'first try', regions: ['eu', 'us'], dry: false },
    });
    expect(permit.shown.map((q) => q.options.map((o) => o.label))).toEqual([
      ['Staging', 'Production'],
      [],
      [],
      ['eu', 'us'],
      ['Yes', 'No'],
    ]);
    expect(permit.shown[3]!.multiSelect).toBe(true);
  });

  it('declines when you dismiss, a required answer doesn’t fit, or the form can’t be cards', async () => {
    const request = form({ replicas: { type: 'integer', title: 'Replicas' } }, ['replicas']);
    expect(
      await answerElicitation(
        askingPermit(() => null),
        request,
        signal,
      ),
    ).toEqual({ action: 'decline' });
    expect(
      await answerElicitation(
        askingPermit(() => 'three'),
        request,
        signal,
      ),
    ).toEqual({ action: 'decline' });
    // An optional field that doesn't fit is left out.
    const optional = form({ replicas: { type: 'integer', title: 'Replicas' } });
    expect(
      await answerElicitation(
        askingPermit(() => '2.5'),
        optional,
        signal,
      ),
    ).toEqual({
      action: 'accept',
      content: {},
    });
    const many = Object.fromEntries(
      Array.from({ length: MAX_ELICIT_FIELDS + 1 }, (_, i) => [`f${i}`, { type: 'string' }]),
    );
    expect(elicitationQuestions(form(many))).toBeNull();
    expect(elicitationQuestions(form({ blob: { type: 'object' } }))).toBeNull();
  });

  it('cancels when the call is stopped while the card waits', async () => {
    const stop = new AbortController();
    const permit = askingPermit(() => {
      stop.abort();
      return null;
    });
    expect(await answerElicitation(permit, form({ a: { type: 'string', title: 'A' } }), stop.signal)).toEqual(
      {
        action: 'cancel',
      },
    );
  });

  it('shows a page to open for URL mode, and accepts only when you say you opened it', async () => {
    const request: ElicitationRequest = {
      serverName: 'docs',
      message: 'Sign in to the docs server.',
      mode: 'url',
      url: 'https://docs.example/auth',
      elicitationId: 'e1',
    };
    const opened = askingPermit((q) => q.options[0]!.label);
    expect(await answerElicitation(opened, request, signal)).toEqual({ action: 'accept' });
    expect(opened.shown[0]).toMatchObject({
      question: 'docs asks you to open a page in your browser',
      detail: 'Sign in to the docs server.\nhttps://docs.example/auth',
    });
    expect(
      await answerElicitation(
        askingPermit(() => 'Decline'),
        request,
        signal,
      ),
    ).toEqual({
      action: 'decline',
    });
  });

  it('keeps two fields with the same title apart', () => {
    const qs = elicitationQuestions(
      form({ a: { type: 'string', title: 'Name' }, b: { type: 'string', title: 'Name' } }),
    )!;
    expect(qs.map((f) => f.prompt.question)).toEqual(['Name', 'Name (2)']);
    for (const f of qs) expect(f.prompt.question).not.toContain(';');
  });
});
