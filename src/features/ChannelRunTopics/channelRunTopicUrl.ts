import { AGENT_CHAT_TOPIC_URL, CHANNEL_URL } from '@lobechat/const';
import type { ChannelRunTopic } from '@lobechat/types';

/**
 * Where a Channel run's row leads: the Agent's topic page, the same conversation page as its own
 * topics. A run done for someone outside the Agent's own users (`forGuest`) is that person's
 * conversation and the server opens it for nobody else, so its row leads to the Channel instead.
 */
export const channelRunTopicUrl = (
  agentId: string,
  {
    channel,
    forGuest,
    id,
    thread,
  }: Pick<ChannelRunTopic, 'channel' | 'forGuest' | 'id' | 'thread'>,
): string =>
  forGuest
    ? CHANNEL_URL(channel.id, thread?.id, channel.projectId)
    : AGENT_CHAT_TOPIC_URL(agentId, id);
