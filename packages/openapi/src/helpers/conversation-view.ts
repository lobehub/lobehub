import {
  type ConversationVisibilityRef,
  type TopicAccessRow,
  topicViewRef,
} from '@/server/routers/lambda/_helpers/conversationResourceGuard';

/**
 * The view ref of a message row read together with its topic: the message's
 * own agent / group decides, like `assertCanViewMessageTargets`, and the
 * joined topic both decides its own visibility and stands in when the message
 * names no agent or group.
 */
export const messageViewRef = (message: {
  agentId: string | null;
  groupId: string | null;
  topic: TopicAccessRow | null;
  topicId: string | null;
}): ConversationVisibilityRef => {
  if (message.agentId || message.groupId) {
    return { agentId: message.agentId, groupId: message.groupId, topic: message.topic };
  }
  return message.topic ? topicViewRef(message.topic) : { topicId: message.topicId };
};
