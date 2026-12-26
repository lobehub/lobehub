import {
  agentShareDocumentAccessScope,
  type ChatTopicBotContext,
  type DocumentAccessScope,
  ordinaryDocumentAccessScope,
  sharedConversationDocumentAccessScope,
} from '@lobechat/types';

import { PERSONAL_SCOPE_BOT_PLATFORMS } from '../aiAgent/deviceAccessPolicy';

/**
 * Whether a run may use the agent documents whose audience is `private`.
 *
 * Decided by the conversation, never by the sender alone: the owner asking in a group still gets
 * the answer in front of everyone there.
 *
 * Fail-closed: a bot run whose owner or conversation type is unknown may not.
 */
export const canUsePrivateDocuments = (botContext?: ChatTopicBotContext): boolean => {
  // LobeHub itself: web, desktop, mobile, tasks and schedules.
  if (!botContext) return true;
  // The platform has no groups, and no field to name the owner in.
  if (PERSONAL_SCOPE_BOT_PLATFORMS.has(botContext.platform)) return true;

  return botContext.isOwner && botContext.isDirectMessage === true;
};

export interface ConversationDocumentScopeInput {
  agentShareVisitor?: { shareId: string; visitorUserId: string };
  botContext?: ChatTopicBotContext;
  topicId?: string;
}

/** The documents one run may reach. Every route to an agent document takes its scope from here. */
export const resolveConversationDocumentScope = ({
  agentShareVisitor,
  botContext,
  topicId,
}: ConversationDocumentScopeInput): DocumentAccessScope => {
  if (agentShareVisitor)
    return agentShareDocumentAccessScope({
      shareId: agentShareVisitor.shareId,
      topicId: topicId ?? '',
      visitorUserId: agentShareVisitor.visitorUserId,
    });

  return canUsePrivateDocuments(botContext)
    ? ordinaryDocumentAccessScope
    : sharedConversationDocumentAccessScope;
};
