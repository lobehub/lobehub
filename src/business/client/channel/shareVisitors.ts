import type { ShareVisitorConversation, ShareVisitorTopicGroup } from '@lobechat/types';

import { channelService } from '@/services/channel';

export type ShareVisitorTopicDetail = Awaited<ReturnType<typeof channelService.shareVisitorTopic>>;

/** Visitors' conversations with the caller's shared Agent. */
export const fetchShareVisitors = (agentId: string): Promise<ShareVisitorConversation[]> =>
  channelService.shareVisitors(agentId);

/** The run topics of those conversations, grouped by visitor. */
export const fetchShareVisitorTopics = (agentId: string): Promise<ShareVisitorTopicGroup[]> =>
  channelService.shareVisitorTopics(agentId);

/** A visitor's run topic with its transcript. */
export const fetchShareVisitorTopic = (topicId: string): Promise<ShareVisitorTopicDetail> =>
  channelService.shareVisitorTopic(topicId);
