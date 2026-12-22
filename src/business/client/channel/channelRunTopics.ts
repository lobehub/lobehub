import type { ChannelRunTopic, ChannelRunTopicDetail } from '@lobechat/types';

/** The Agent's Channel run topics the caller may read. The default has none. */
export const fetchChannelRunTopics = async (_agentId: string): Promise<ChannelRunTopic[]> => [];

/** A Channel run topic with its transcript; `undefined` when it cannot be read. */
export const fetchChannelRunTopic = async (
  _topicId: string,
): Promise<ChannelRunTopicDetail | undefined> => undefined;
