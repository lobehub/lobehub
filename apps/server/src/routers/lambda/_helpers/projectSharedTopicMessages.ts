import { omitToolWorkRegistration } from '@lobechat/agent-runtime';
import {
  type AssistantContentBlock,
  ChatErrorType,
  type ChatMessageError,
  type UIChatMessage,
} from '@lobechat/types';

const projectError = (
  error: ChatMessageError | null | undefined,
): ChatMessageError | null | undefined => {
  if (!error) return error;

  const traceId = error.body?.traceId;

  return {
    ...(typeof traceId === 'string' ? { body: { traceId } } : {}),
    type: ChatErrorType.InternalServerError,
  };
};

const projectAssistantContentBlock = (block: AssistantContentBlock): AssistantContentBlock => ({
  ...omitSubscriptionRoute(block),
  council: block.council?.map(projectMessage),
  error: projectError(block.error),
  tools: block.tools?.map((tool) => ({
    ...tool,
    result: tool.result ? { ...tool.result, error: undefined } : undefined,
  })),
});

/** The account label and device a turn ran on belong to its owner, not to a link's visitors. */
const omitSubscriptionRoute = <T extends { metadata?: UIChatMessage['metadata'] }>(
  message: T,
): T => {
  if (!message.metadata || !('subscriptionRoute' in message.metadata)) return message;
  const { subscriptionRoute: _route, ...metadata } = message.metadata;
  return { ...message, metadata };
};

const projectMessage = (message: UIChatMessage): UIChatMessage => ({
  ...omitSubscriptionRoute(omitToolWorkRegistration(message)),
  children: message.children?.map(projectAssistantContentBlock),
  ...(message.columns && { columns: message.columns.map((column) => column.map(projectMessage)) }),
  compressedMessages: message.compressedMessages?.map(projectMessage),
  error: projectError(message.error),
  members: message.members?.map(projectMessage),
  pluginError: undefined,
  tasks: message.tasks?.map(projectMessage),
});

/** Preserve shared content while projecting stored diagnostics into visitor-safe errors. */
export const projectSharedTopicMessages = (messages: UIChatMessage[]): UIChatMessage[] =>
  messages.map(projectMessage);
