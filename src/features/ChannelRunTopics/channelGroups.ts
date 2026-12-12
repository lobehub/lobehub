import type { ChannelRunTopic } from '@lobechat/types';

export interface ChannelRunTopicGroup {
  channel: ChannelRunTopic['channel'];
  /** Newest first. */
  topics: ChannelRunTopic[];
}

const time = (value: Date | string) => new Date(value).getTime();

/**
 * Channel run topics grouped by their Channel for the sidebar: the most recently active Channel
 * first, and the newest topic first inside each Channel.
 */
export const groupChannelRunTopicsByChannel = (
  topics: ChannelRunTopic[],
): ChannelRunTopicGroup[] => {
  const groups = new Map<string, ChannelRunTopicGroup>();
  const sorted = [...topics].sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
  for (const topic of sorted) {
    const group = groups.get(topic.channel.id);
    if (group) group.topics.push(topic);
    else groups.set(topic.channel.id, { channel: topic.channel, topics: [topic] });
  }
  // Topics were sorted before grouping, so groups are already in order of their newest topic.
  return [...groups.values()];
};

const CHANNEL_RUN_TOPIC_ROUTE = /^(?:\/[^/]+)?\/agent\/[^/]+\/channel-topic\/([^/]+)\/?$/;

const stripDevProxy = (pathname: string) =>
  pathname.replace(/^\/_dangerous_local_dev_proxy(?=\/)/, '');

/**
 * The Channel run topic a URL opens, if any. Anchored on the Agent subroute, with an optional
 * workspace slug; the sidebar then lists Channel run topics instead of the Agent's own topics.
 */
export const getChannelRunTopicIdFromPath = (pathname: string): string | undefined =>
  CHANNEL_RUN_TOPIC_ROUTE.exec(stripDevProxy(pathname))?.[1];
