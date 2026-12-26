import type { ChannelRunTopic } from '@lobechat/types';

/** The Agent's Channel run topics the caller may read. The default has none. */
export const fetchChannelRunTopics = async (_agentId: string): Promise<ChannelRunTopic[]> => [];
