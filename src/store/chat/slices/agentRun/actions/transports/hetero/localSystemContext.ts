import {
  buildHeterogeneousSystemPrompt,
  formatRunIdentityContext,
  type HeterogeneousRunIdentity,
} from '@lobechat/heterogeneous-agents';
import { formatContextSelections, formatPageSelections } from '@lobechat/prompts';
import type { ContextSelection, PageSelection } from '@lobechat/types';

import {
  formatUncommittedChangesContext,
  type UncommittedChanges,
} from '@/helpers/uncommittedChanges';
import { getAgentStoreState } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';

/** {@link readLocalUncommittedChanges}, for the executor that builds this context. */
export { readLocalUncommittedChanges as readUncommitted } from './localUncommittedChanges';

/** System context a locally spawned CLI receives with the prompt. */
export const buildLocalHeterogeneousSystemContext = ({
  agentSystemContext,
  contextSelections,
  identity,
  pageSelections,
  previousConversation,
  uncommittedChanges,
}: {
  agentSystemContext?: string;
  contextSelections?: ContextSelection[];
  /**
   * The ids the spawn exports as `LOBEHUB_TOPIC_ID` / `LOBEHUB_AGENT_ID` /
   * `LOBEHUB_WORKSPACE_ID`, named in the turn so the agent knows them without a
   * tool call (`formatRunIdentityContext`).
   */
  identity?: HeterogeneousRunIdentity;
  pageSelections?: PageSelection[];
  previousConversation?: string;
  /** Someone's uncommitted work in the working directory (`readLocalUncommittedChanges`). */
  uncommittedChanges?: UncommittedChanges;
}): string | undefined => {
  const parts: string[] = [];

  if (agentSystemContext?.trim()) parts.push(agentSystemContext.trim());
  if (uncommittedChanges) parts.push(formatUncommittedChangesContext(uncommittedChanges));
  if (previousConversation) parts.push(previousConversation);

  const selectionContext =
    contextSelections && contextSelections.length > 0
      ? formatContextSelections(contextSelections)
      : pageSelections && pageSelections.length > 0
        ? formatPageSelections(pageSelections)
        : '';

  if (selectionContext) parts.push(selectionContext);

  const identityContext = formatRunIdentityContext(identity);
  if (identityContext) parts.push(identityContext);

  return parts.length > 0 ? parts.join('\n\n') : undefined;
};

/**
 * What a locally spawned CLI appends to its own system prompt: the identity
 * line and the agent's core instruction, for an agent type that takes them
 * (Claude Code). The share visitor's `lh work` rule never applies: a share run
 * is always dispatched by the server.
 */
export const localSystemPrompt = (agentType: string, agentId: string): string | undefined =>
  buildHeterogeneousSystemPrompt(agentType, {
    systemRole: agentByIdSelectors.getAgentSystemRoleById(agentId)(getAgentStoreState()),
  });
