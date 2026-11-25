/**
 * Strukt's space tools for agents that have no questions, approvals, phases or to-dos of their
 * own that reach Strukt (D7.4, D23.1): `ask_user`, `request_approval`, `add_todo`, `set_phase`,
 * `report_blocked` and `wait_for_memory`. They go with the space's other host tools
 * (`message_space` and the rest) and reach the agent over its session's MCP endpoint. Claude
 * doesn't get them: its own question tool and permission prompts already reach the same cards.
 */
import type { HostTool, HostToolResult, ToolPermit } from '@strukt/providers';
import { z } from 'zod';
import type { InboxService } from '../inbox';

export const SPACE_AGENT_TOOL_NAMES = [
  'ask_user',
  'request_approval',
  'add_todo',
  'set_phase',
  'report_blocked',
  'wait_for_memory',
] as const;

const Option = z.object({
  label: z.string().trim().min(1).max(200),
  description: z.string().max(500).optional(),
});
export const AskUserArgs = z
  .object({
    question: z.string().trim().min(1).max(1000),
    /** The choices to offer. Mark the one you recommend with "(Recommended)". */
    options: z.array(Option).max(6).optional(),
    multiSelect: z.boolean().optional(),
  })
  .strict();
export const RequestApprovalArgs = z
  .object({
    /** What you want to do, in a line: "Delete the old migrations folder". */
    action: z.string().trim().min(1).max(300),
    /** Why, in a sentence or two. */
    reason: z.string().trim().max(1000).optional(),
    /** The exact command, file or change, when there is one. */
    detail: z.string().max(4000).optional(),
  })
  .strict();
export const AddTodoArgs = z
  .object({ title: z.string().trim().min(1).max(300), detail: z.string().max(2000).optional() })
  .strict();
export const SetPhaseArgs = z.object({ phase: z.string().trim().min(1).max(60) }).strict();
export const ReportBlockedArgs = z
  .object({
    /** What stops you, and what you need from the user. */
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();
export const WaitForMemoryArgs = z.object({}).strict();

export interface SpaceAgentToolsDeps {
  spaceId: string;
  /** The session's requirement: its question and approval cards. */
  requirement: ToolPermit;
  inbox?: Pick<InboxService, 'add' | 'wait'>;
  /** Records the phase the agent says it is in, as a `phase` event would. */
  phase: (phase: string) => void;
  /** The memory level that holds work back, or null when memory is fine. */
  memoryHold: () => string | null;
  /** Aborted when the session closes: cards it waits on stop waiting. */
  signal: AbortSignal;
  /** How long `wait_for_memory` waits at most. Default 10 minutes. */
  waitMs?: number;
  /** How often it looks. Default 2 s. */
  pollMs?: number;
}

const bad = (text: string): HostToolResult => ({ text, isError: true });
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });

/** The space tools for one session. */
export function spaceAgentTools(d: SpaceAgentToolsDeps): HostTool[] {
  return [
    {
      name: 'ask_user',
      description:
        'Asks the user a question in the space and waits for the answer. Offer options when there ' +
        'are clear choices, and mark the one you recommend with "(Recommended)".',
      input: AskUserArgs,
      readOnly: true,
      run: async (args) => {
        const p = AskUserArgs.safeParse(args);
        if (!p.success) return bad('Give `question`, and `options` as a list of `{ label }`.');
        const answers = await d.requirement.ask(
          [
            {
              question: p.data.question,
              options: p.data.options ?? [],
              ...(p.data.multiSelect ? { multiSelect: true } : {}),
            },
          ],
          d.signal,
        );
        if (!answers) return { text: 'The user dismissed the question. Go with your recommendation.' };
        return { text: answers[p.data.question] ?? Object.values(answers).join('\n') };
      },
    },
    {
      name: 'request_approval',
      description:
        'Asks the user to allow something before you do it (deleting, publishing, anything hard ' +
        'to undo). Waits for the answer. Go on only when it says Approved.',
      input: RequestApprovalArgs,
      readOnly: true,
      run: async (args) => {
        const p = RequestApprovalArgs.safeParse(args);
        if (!p.success) return bad('Give `action`, and `reason` when it helps.');
        if (!d.inbox) return { text: 'Not approved: there is nowhere to ask the user.' };
        const card = d.inbox.add({
          kind: 'approval',
          spaceId: d.spaceId,
          title: `${p.data.action.replace(/[.?]+$/, '')}?`,
          body: p.data.reason || 'The agent asks before going on.',
          detail: p.data.detail ?? p.data.action,
          blocking: true,
        });
        const answer = await d.inbox.wait(card.id, d.signal);
        if (answer?.allow) return { text: 'Approved.' };
        return {
          text: `Not approved.${answer?.text ? ` The user said: ${answer.text}` : ''} Find another way or ask.`,
        };
      },
    },
    {
      name: 'add_todo',
      description: "Adds a to-do to the space's Needs you, for something the user should do or check.",
      input: AddTodoArgs,
      readOnly: false,
      run: async (args) => {
        const p = AddTodoArgs.safeParse(args);
        if (!p.success) return bad('Give `title`.');
        if (!d.inbox) return bad('There is nowhere to add it.');
        d.inbox.add({
          kind: 'todo',
          spaceId: d.spaceId,
          title: p.data.title,
          ...(p.data.detail ? { body: p.data.detail } : {}),
        });
        return { text: 'Added to the space’s to-dos.' };
      },
    },
    {
      name: 'set_phase',
      description: 'Says which phase of the work you are in now (plan, build, test, review…).',
      input: SetPhaseArgs,
      readOnly: false,
      run: async (args) => {
        const p = SetPhaseArgs.safeParse(args);
        if (!p.success) return bad('Give `phase`.');
        d.phase(p.data.phase);
        return { text: `Phase: ${p.data.phase}.` };
      },
    },
    {
      name: 'report_blocked',
      description:
        "Tells the user you can't go on and why, in the space's Needs you. Their reply comes back " +
        'as a message. End your turn after it.',
      input: ReportBlockedArgs,
      readOnly: false,
      run: async (args) => {
        const p = ReportBlockedArgs.safeParse(args);
        if (!p.success) return bad('Give `reason`.');
        if (!d.inbox) return bad('There is nowhere to tell the user.');
        d.inbox.add({
          kind: 'question',
          spaceId: d.spaceId,
          title: `Blocked: ${p.data.reason}`,
          body: 'The agent stopped and waits for you. Your reply goes to it.',
        });
        return { text: 'The user will see it. End your turn; their reply comes as a message.' };
      },
    },
    {
      name: 'wait_for_memory',
      description:
        'Waits until the Mac has memory to spare again, before something heavy (a full build or ' +
        'test run). Returns at once when memory is fine.',
      input: WaitForMemoryArgs,
      readOnly: true,
      run: async () => {
        const until = Date.now() + (d.waitMs ?? 10 * 60_000);
        while (d.memoryHold() && Date.now() < until && !d.signal.aborted)
          await sleep(d.pollMs ?? 2_000, d.signal);
        return d.memoryHold()
          ? { text: 'Memory is still short. Carry on with light work only, or stop and report it.' }
          : { text: 'Memory is fine. Carry on.' };
      },
    },
  ];
}
