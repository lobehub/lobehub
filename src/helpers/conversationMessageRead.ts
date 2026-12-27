import { type MessageReadQueryContext, messageService } from '@/services/message';

import { resolveGatewayModeEnabled } from './gatewayMode';
import { canUseGatewayProtocolV2 } from './gatewayProtocol';

/**
 * The conversation-list read every rendering surface shares.
 *
 * It asks for projected tool payloads (`@lobechat/tool-view-model`) only for a
 * protocol-v2 client whose runs execute on the server. Both halves matter:
 *
 * - Protocol v2 is what the projection ships with, so it moves with the same
 *   rollout dial rather than reaching everyone the moment this code deploys.
 * - Gateway mode is the correctness half. Off it, the run executes in the
 *   browser and assembles its LLM context from the very list this read fills
 *   (`dbMessagesMap` → `ClientMessageTransport`), so a projected tool result
 *   would silently vanish from the model's view of its own work. Whole payloads
 *   are the answer that cannot lose data, so that is what an unknown or
 *   client-side agent gets.
 *
 * ClientMessageTransport refills omitted payloads before building a client context.
 */
export const isProjectedConversationRead = (): boolean =>
  canUseGatewayProtocolV2() && resolveGatewayModeEnabled();

const withConversationReadOptions = (context: MessageReadQueryContext): MessageReadQueryContext => {
  const projected = isProjectedConversationRead();

  return {
    ...context,
    omitReasoningContent: projected,
    projectToolPayloads: projected,
  };
};

export const readConversationMessages = (
  context: MessageReadQueryContext,
): Promise<Awaited<ReturnType<typeof messageService.getMessages>>> =>
  messageService.getMessages(withConversationReadOptions(context));

/**
 * The paged form of {@link readConversationMessages}, for the message-list
 * cache: the newest round-cursor window of a topic, or the plain list for other
 * contexts. Same projection gate.
 */
export const readConversationMessageListPage = (
  context: MessageReadQueryContext,
): ReturnType<typeof messageService.getMessageListPage> =>
  messageService.getMessageListPage(withConversationReadOptions(context));

export const readEarlierConversationMessages = (
  context: MessageReadQueryContext,
  cursor: Parameters<typeof messageService.getEarlierMessages>[1],
): ReturnType<typeof messageService.getEarlierMessages> =>
  messageService.getEarlierMessages(withConversationReadOptions(context), cursor);
