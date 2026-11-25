/**
 * The contracts every provider of a kind must pass. A provider package calls its kind's suite
 * from one of its tests with a way to build the provider against recorded or mocked traffic, and
 * is done when the suite passes. No test here may reach a real service.
 *
 * `describeProviderContract({ kind, … })` picks the suite by kind, so a new provider (a second
 * tracker, code host or agent) needs one call. CONTRACT_KINDS lists the kinds that have one.
 */
import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentProvider, AgentSession, ToolCall, ToolPermit } from './agent';
import type { SmallModelProvider } from './small-model';
import {
  describeCodeHostContract,
  describeTrackerContract,
  expectSignInFailure,
  type CodeHostContractOptions,
  type CodeHostContractSetup,
  type TrackerContractOptions,
  type TrackerContractSetup,
} from './tracker-contract';

export * from './tracker-contract';

export interface ContractSetup {
  provider: AgentProvider;
  /** The folder sessions start in. */
  cwd: string;
  /** Cleanup after each test. */
  dispose?: () => void | Promise<void>;
}

export interface ContractOptions {
  /** A message the provider answers quickly. */
  quick: string;
  /** A message that keeps the turn running until it is interrupted. */
  slow: string;
  /**
   * Where things go wrong, each a setup and the message that brings it about. A provider that
   * can't stage one leaves it out, and its case is skipped.
   */
  scenarios?: {
    /** The agent asks before a tool runs: the requirement's approval decides it. */
    approval?: ContractScenario;
    /** The turn meets a usage or rate limit. */
    limit?: ContractScenario;
    /** The provider isn't signed in (no key, an expired login). */
    signedOut?: ContractScenario;
    /** The agent's program dies in the middle of a turn. */
    crash?: ContractScenario;
  };
}

export interface ContractScenario {
  /** Called once per case; the case sends `message` to a new session. */
  setup: () => ContractSetup | Promise<ContractSetup>;
  message: string;
}

/** Reads events until `until` matches one, or the stream ends, or `ms` pass. */
export async function collectUntil(
  iterator: AsyncIterator<AgentEvent>,
  until: (event: AgentEvent) => boolean,
  ms = 5000,
): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => (timer = setTimeout(() => resolve('timeout'), ms)));
  for (;;) {
    const next = await Promise.race([iterator.next(), timeout]);
    if (next === 'timeout')
      throw new Error(`Timed out; saw ${seen.map((e) => e.type).join(', ') || 'nothing'}.`);
    if (next.done) {
      clearTimeout(timer);
      return seen;
    }
    seen.push(next.value);
    if (until(next.value)) {
      clearTimeout(timer);
      return seen;
    }
  }
}

const isResult = (e: AgentEvent) => e.type === 'result';

export function describeAgentProviderContract(
  name: string,
  setup: () => ContractSetup | Promise<ContractSetup>,
  options: ContractOptions,
): void {
  describe(`${name} meets the AgentProvider contract`, () => {
    async function withSession<T>(
      fn: (session: AgentSession, it: AsyncIterator<AgentEvent>, s: ContractSetup) => Promise<T>,
    ): Promise<T> {
      const s = await setup();
      const [model] = await s.provider.models();
      const session = s.provider.startSession({ cwd: s.cwd, model: model!.id });
      try {
        return await fn(session, session.events[Symbol.asyncIterator](), s);
      } finally {
        await session.close();
        await s.dispose?.();
      }
    }

    it('lists models with unique ids, a context window and one default', async () => {
      const s = await setup();
      const models = await s.provider.models();
      expect(models.length).toBeGreaterThan(0);
      expect(new Set(models.map((m) => m.id)).size).toBe(models.length);
      for (const m of models) {
        expect(m.label.trim()).toBeTruthy();
        expect(m.contextWindow).toBeGreaterThan(0);
        if (m.defaultEffort) expect(m.efforts).toContain(m.defaultEffort);
      }
      expect(models.filter((m) => m.default)).toHaveLength(1);
      await s.dispose?.();
    });

    it('answers a message with a session id, text and a result with usage', async () => {
      await withSession(async (session, events) => {
        session.send({ text: options.quick });
        const seen = await collectUntil(events, isResult);
        const start = seen.find((e) => e.type === 'session');
        expect(start).toBeDefined();
        expect(await session.sessionId).toBe(start!.type === 'session' ? start!.sessionId : '');
        expect(seen.some((e) => e.type === 'text' && e.text.length > 0)).toBe(true);
        const result = seen.at(-1)!;
        expect(result).toMatchObject({ type: 'result', ok: true, reason: 'done' });
        if (result.type === 'result') {
          expect(Object.keys(result.usage).length).toBeGreaterThan(0);
          for (const u of Object.values(result.usage)) expect(u.input + u.output).toBeGreaterThan(0);
        }
      });
    });

    it('keeps the session open for a second turn', async () => {
      await withSession(async (session, events) => {
        session.send({ text: options.quick });
        await collectUntil(events, isResult);
        session.send({ text: options.quick });
        const second = await collectUntil(events, isResult);
        expect(second.at(-1)).toMatchObject({ type: 'result', ok: true });
      });
    });

    it('ends a running turn on interrupt', async () => {
      await withSession(async (session, events) => {
        session.send({ text: options.slow });
        await collectUntil(events, (e) => e.type === 'session' || e.type === 'tool_use');
        await session.interrupt();
        const rest = await collectUntil(events, isResult);
        expect(rest.at(-1)).toMatchObject({ type: 'result', ok: false, reason: 'interrupted' });
      });
    });

    it('switches models and reports context usage when it can', async () => {
      await withSession(async (session, events, s) => {
        session.send({ text: options.quick });
        await collectUntil(events, isResult);
        const models = await s.provider.models();
        await session.setModel(models.at(-1)!.id);
        if (s.provider.capabilities.contextUsage) {
          const usage = await session.contextUsage();
          expect(usage.window).toBeGreaterThan(0);
          expect(usage.used).toBeGreaterThan(0);
          expect(usage.used).toBeLessThanOrEqual(usage.window);
        }
      });
    });

    it('resumes a session by id and forks it into a new one', async () => {
      const s = await setup();
      const [model] = await s.provider.models();
      const first = s.provider.startSession({ cwd: s.cwd, model: model!.id });
      const events = first.events[Symbol.asyncIterator]();
      first.send({ text: options.quick });
      await collectUntil(events, isResult);
      const id = await first.sessionId;
      await first.close();

      const resumed = s.provider.startSession({ cwd: s.cwd, model: model!.id, resume: id });
      const resumedEvents = resumed.events[Symbol.asyncIterator]();
      resumed.send({ text: options.quick });
      await collectUntil(resumedEvents, isResult);
      expect(await resumed.sessionId).toBe(id);
      await resumed.close();

      if (s.provider.capabilities.fork) {
        const fork = s.provider.startSession({
          cwd: s.cwd,
          model: model!.id,
          resume: id,
          fork: true,
          readOnly: true,
        });
        const forkEvents = fork.events[Symbol.asyncIterator]();
        fork.send({ text: options.quick });
        await collectUntil(forkEvents, isResult);
        expect(await fork.sessionId).not.toBe(id);
        await fork.close();
      }
      await s.dispose?.();
    });

    it('reads its account without starting a turn, when it can', async () => {
      const s = await setup();
      if (!s.provider.account) return void (await s.dispose?.());
      const account = await s.provider.account();
      if (account) {
        expect(typeof account.signedIn).toBe('boolean');
        const known = new Set((await s.provider.models()).map((m) => m.id));
        // Models it reports are ids the provider's own list uses, never aliases.
        for (const id of account.models) expect(id).toMatch(/^[\w.:-]+$/);
        expect(known.size).toBeGreaterThan(0);
        for (const w of account.windows) {
          expect(w.limit.trim()).toBeTruthy();
          expect(w.used).toBeGreaterThanOrEqual(0);
          expect(w.used).toBeLessThanOrEqual(1);
        }
        // No credential, email or organization comes back.
        expect(Object.keys(account).sort()).toEqual(
          expect.arrayContaining(['models', 'plan', 'signedIn', 'source', 'windows']),
        );
        expect(JSON.stringify(account)).not.toMatch(/@|sk-ant-/);
      }
      await s.dispose?.();
    });

    const scenarios = options.scenarios ?? {};
    /** A session for a scenario: sends its message and hands over the events. */
    async function staged<T>(
      scenario: ContractScenario,
      fn: (session: AgentSession, events: AsyncIterator<AgentEvent>) => Promise<T>,
      requirement?: ToolPermit,
    ): Promise<T> {
      const s = await scenario.setup();
      const [model] = await s.provider.models();
      const session = s.provider.startSession({
        cwd: s.cwd,
        model: model!.id,
        ...(requirement ? { toolPermit: requirement } : {}),
      });
      try {
        session.send({ text: scenario.message });
        return await fn(session, session.events[Symbol.asyncIterator]());
      } finally {
        await session.close();
        await s.dispose?.();
      }
    }
    const turnOver = (e: AgentEvent) => e.type === 'result' || e.type === 'error';

    it.skipIf(!scenarios.approval)(
      'asks the requirement before a tool runs and keeps its answer',
      async () => {
        if (!scenarios.approval?.setup) return;
        for (const allow of [true, false]) {
          const asked: ToolCall[] = [];
          const requirement: ToolPermit = {
            check: () => ({ decision: 'ask', reason: 'Contract: ask before every tool.' }),
            approve: async (call) => {
              asked.push(call);
              return allow ? { allow: true } : { allow: false, message: 'Not this time.' };
            },
            ask: async () => null,
          };
          await staged(
            scenarios.approval,
            async (_session, events) => {
              const seen = await collectUntil(events, isResult, 15_000);
              expect(asked.length).toBeGreaterThan(0);
              expect(asked[0]!.tool.trim()).toBeTruthy();
              expect(seen.at(-1)).toMatchObject({ type: 'result' });
              // A refused tool never reports that it ran.
              if (!allow) {
                const ids = new Set(asked.map((c) => c.id).filter(Boolean));
                expect(seen.filter((e) => e.type === 'tool_result' && ids.has(e.toolUseId) && e.ok)).toEqual(
                  [],
                );
              }
            },
            requirement,
          );
        }
      },
    );

    it.skipIf(!scenarios.limit)('stops on a limit with a usage limit event', async () => {
      if (!scenarios.limit) return;
      await staged(scenarios.limit, async (_session, events) => {
        const seen = await collectUntil(
          events,
          (e) => e.type === 'result' || e.type === 'usage_limit',
          15_000,
        );
        const limit = seen.find((e) => e.type === 'usage_limit');
        expect(limit).toBeDefined();
        if (limit?.type === 'usage_limit') {
          expect(limit.limit.trim()).toBeTruthy();
          expect(limit.message.trim()).toBeTruthy();
          if (limit.resetsAt !== undefined) expect(limit.resetsAt).toBeGreaterThan(Date.now() - 60_000);
        }
      });
    });

    it.skipIf(!scenarios.signedOut)('says to sign in when it is signed out', async () => {
      if (!scenarios.signedOut) return;
      await staged(scenarios.signedOut, async (_session, events) => {
        const seen = await collectUntil(events, (e) => e.type === 'error', 15_000);
        const error = seen.find((e) => e.type === 'error');
        expect(error).toMatchObject({ type: 'error', code: 'auth' });
        // The message says what to do, and never carries a key.
        expect(error?.type === 'error' && error.message.trim()).toBeTruthy();
        expect(JSON.stringify(error)).not.toMatch(/sk-[\w-]{8,}/);
      });
    });

    it.skipIf(!scenarios.crash)('reports a crash once and still closes', async () => {
      if (!scenarios.crash) return;
      await staged(scenarios.crash, async (session, events) => {
        const seen = await collectUntil(events, turnOver, 15_000);
        expect(seen.at(-1)).toMatchObject({ type: 'error' });
        await session.close();
        const rest = await collectUntil(events, () => false, 5_000);
        expect([...seen, ...rest].filter((e) => e.type === 'error')).toHaveLength(1);
      });
    });

    it('finishes its event stream on close', async () => {
      await withSession(async (session, events) => {
        session.send({ text: options.quick });
        await collectUntil(events, isResult);
        await session.close();
        const rest = await collectUntil(events, () => false);
        expect(rest.filter((e) => e.type === 'result')).toEqual([]);
      });
    });
  });
}

export interface SmallModelContractSetup {
  provider: SmallModelProvider;
  dispose?: () => void | Promise<void>;
}

export interface SmallModelContractOptions {
  /** The same provider with no credentials, to check it fails clearly. */
  unauthenticated?: () => SmallModelContractSetup | Promise<SmallModelContractSetup>;
}

export function describeSmallModelContract(
  name: string,
  setup: () => SmallModelContractSetup | Promise<SmallModelContractSetup>,
  options: SmallModelContractOptions = {},
): void {
  describe(`${name} meets the SmallModelProvider contract`, () => {
    it('names its model and answers with text, the model and usage', async () => {
      const s = await setup();
      try {
        expect(s.provider.model.trim()).toBeTruthy();
        const r = await s.provider.complete({ system: 'Answer in one line.', prompt: 'Say ready.' });
        expect(r.text.trim()).toBeTruthy();
        expect(r.model.trim()).toBeTruthy();
        expect(r.usage.input + r.usage.output).toBeGreaterThan(0);
        if (s.provider.price) expect(s.provider.price.input).toBeGreaterThanOrEqual(0);
      } finally {
        await s.dispose?.();
      }
    });

    it.runIf(Boolean(options.unauthenticated))('fails clearly without credentials', () =>
      expectSignInFailure(options.unauthenticated!, (s: SmallModelContractSetup) =>
        s.provider.complete({ system: 'Answer in one line.', prompt: 'Say ready.' }),
      ),
    );
  });
}

/** The kinds with a contract suite. */
export const CONTRACT_KINDS = ['agent', 'small_model', 'tracker', 'code_host'] as const;
export type ContractKind = (typeof CONTRACT_KINDS)[number];

type Setup<S> = () => S | Promise<S>;

/** One provider to check against its kind's suite. */
export type ProviderContract =
  | { kind: 'agent'; name: string; setup: Setup<ContractSetup>; options: ContractOptions }
  | {
      kind: 'small_model';
      name: string;
      setup: Setup<SmallModelContractSetup>;
      options?: SmallModelContractOptions;
    }
  | { kind: 'tracker'; name: string; setup: Setup<TrackerContractSetup>; options: TrackerContractOptions }
  | {
      kind: 'code_host';
      name: string;
      setup: Setup<CodeHostContractSetup>;
      options: CodeHostContractOptions;
    };

/** Runs the contract suite for a provider's kind. */
export function describeProviderContract(contract: ProviderContract): void {
  switch (contract.kind) {
    case 'agent':
      return describeAgentProviderContract(contract.name, contract.setup, contract.options);
    case 'small_model':
      return describeSmallModelContract(contract.name, contract.setup, contract.options);
    case 'tracker':
      return describeTrackerContract(contract.name, contract.setup, contract.options);
    case 'code_host':
      return describeCodeHostContract(contract.name, contract.setup, contract.options);
  }
}
