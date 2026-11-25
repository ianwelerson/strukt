/**
 * Workflows a pull removed from a project's repo (`workflows.removed`). Their card offers to make
 * a new workflow from the removed one, on Home and on the project's Workflow tab.
 */
import type { WorkflowRow } from '@strukt/ui-kit/workflows';

export interface RemovedWorkflow {
  cardId: string;
  projectId: string;
  workflowId: string;
  name: string;
  /** Where its file was, relative to the repo. */
  file: string;
  /** It was the project's workflow for new spaces. */
  wasDefault: boolean;
  removedAt: number;
  workflow: WorkflowRow;
}

/** What a card about a removed workflow carries as `about`. */
export const WORKFLOW_REMOVED = 'workflow_removed';

let asked: string | null = null;

/** Home's button: the Workflow tab opens the editor for this card's workflow when it shows. */
export function askToRecreate(cardId: string): void {
  asked = cardId;
}

/** The card the Workflow tab was asked to open the editor for, once. */
export function takeRecreateAsk(): string | null {
  const id = asked;
  asked = null;
  return id;
}
