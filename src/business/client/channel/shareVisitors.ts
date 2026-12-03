import type {
  ShareVisitorConversation,
  ShareVisitorTopicDetail,
  ShareVisitorTopicGroup,
} from '@lobechat/types';

/** Visitors' conversations with the caller's shared Agent. The default has none. */
export const fetchShareVisitors = async (
  _agentId: string,
): Promise<ShareVisitorConversation[]> => [];

/** The run topics of those conversations, grouped by visitor. The default has none. */
export const fetchShareVisitorTopics = async (
  _agentId: string,
): Promise<ShareVisitorTopicGroup[]> => [];

/** A visitor's run topic with its transcript; `undefined` when it cannot be read. */
export const fetchShareVisitorTopic = async (
  _topicId: string,
): Promise<ShareVisitorTopicDetail | undefined> => undefined;
