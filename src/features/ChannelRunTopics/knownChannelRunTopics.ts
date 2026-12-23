/**
 * Topic ids already seen as Channel runs this session. A Channel run opens at the Agent's own
 * topic URL, so the chat route tells it apart by id: a run listed in the sidebar or on the topics
 * page is shown as one at once, without first asking the server about it.
 */
const known = new Set<string>();

export const rememberChannelRunTopics = <T extends { id: string }>(topics: T[]): T[] => {
  for (const topic of topics) known.add(topic.id);
  return topics;
};

export const isKnownChannelRunTopic = (topicId: string) => known.has(topicId);
