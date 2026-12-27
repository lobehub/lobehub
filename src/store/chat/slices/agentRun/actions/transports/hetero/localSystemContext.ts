import { buildHeterogeneousSystemPrompt } from '@lobechat/heterogeneous-agents';
import {
  formatContextSelections,
  formatPageSelections,
  speakingStylePrompt,
} from '@lobechat/prompts';
import type { ContextSelection, PageSelection } from '@lobechat/types';

import {
  formatUncommittedChangesContext,
  type UncommittedChanges,
} from '@/helpers/uncommittedChanges';
import { getAgentStoreState } from '@/store/agent';
import { agentByIdSelectors, chatConfigByIdSelectors } from '@/store/agent/selectors';

/** {@link readLocalUncommittedChanges}, for the executor that builds this context. */
export { readLocalUncommittedChanges as readUncommitted } from './localUncommittedChanges';

/** System context a locally spawned CLI receives with the prompt. */
export const buildLocalHeterogeneousSystemContext = ({
  agentSystemContext,
  contextSelections,
  pageSelections,
  previousConversation,
  uncommittedChanges,
}: {
  agentSystemContext?: string;
  contextSelections?: ContextSelection[];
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

  return parts.length > 0 ? parts.join('\n\n') : undefined;
};

/**
 * What a locally spawned CLI appends to its own system prompt: the identity
 * line, the agent's core instruction and its speaking style, for an agent type that takes them
 * (Claude Code). The share visitor's `lh work` rule never applies: a share run
 * is always dispatched by the server.
 */
export const localSystemPrompt = (agentType: string, agentId: string): string | undefined =>
  buildHeterogeneousSystemPrompt(agentType, {
    speakingStyle: speakingStylePrompt(
      chatConfigByIdSelectors.getChatConfigById(agentId)(getAgentStoreState()).speakingStyle,
    ),
    systemRole: agentByIdSelectors.getAgentSystemRoleById(agentId)(getAgentStoreState()),
  });
