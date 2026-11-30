/**
 * Reading a source with AI (ADR 0017): for a source whose result is unstructured text, a small
 * model turns the raw result into rows of the fields the spec names. It spends tokens, so it is
 * opt-in per source (`read: { from: "model", fields }`), runs only when a refresh's raw result
 * changed, and each run is recorded in Activity as a model call for the dashboard.
 *
 * The result is data: the prompt says so, the answer must follow a JSON Schema of exactly the
 * named fields, and only scalar values are kept. Nothing the model writes is run or linked
 * unchecked; rows go through the same renames and link checks as any other source.
 */
import type { CallRecorder, SmallModelProvider } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { completeTracked } from '../activity/small';
import { modelReadPrompt, rowsFromModel, type DashboardModelReader } from './modelRead';

export * from './modelRead';

/**
 * The model reader over the small-model provider (Claude Haiku), each run recorded with its
 * tokens and cost for the dashboard's project.
 */
export function smallModelReader(deps: {
  smallModel: () => SmallModelProvider | undefined;
  calls?: CallRecorder;
}): DashboardModelReader {
  return {
    async read({ fields, result, what, projectId }) {
      const small = deps.smallModel();
      if (!small)
        throw new StruktError(
          'UNAVAILABLE',
          'Reading a source with AI needs Claude connected in Settings › Connections.',
        );
      const answer = await completeTracked(
        small,
        { ...modelReadPrompt({ fields, result, what }), maxTokens: 4000 },
        deps.calls,
        { name: 'dashboard reading', purpose: 'dashboard', projectId },
      );
      return rowsFromModel(answer.text, fields);
    },
  };
}
