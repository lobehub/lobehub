import type { ChannelRunTopic } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { getChannelRunTopicIdFromPath, groupChannelRunTopicsByChannel } from './channelGroups';

const topic = (id: string, channelId: string, updatedAt: string): ChannelRunTopic => ({
  channel: { id: channelId, projectId: null, title: `# ${channelId}` },
  createdAt: new Date(updatedAt),
  id,
  preview: null,
  requester: null,
  thread: null,
  title: id,
  totalCost: 0,
  totalTokens: 0,
  updatedAt: new Date(updatedAt),
});

describe('groupChannelRunTopicsByChannel', () => {
  it('puts the most recently active Channel first, newest topic first inside it', () => {
    const groups = groupChannelRunTopicsByChannel([
      topic('a1', 'product', '2026-12-01T10:00:00Z'),
      topic('b1', 'support', '2026-12-02T10:00:00Z'),
      topic('a2', 'product', '2026-12-03T10:00:00Z'),
    ]);

    expect(groups.map((group) => group.channel.id)).toEqual(['product', 'support']);
    expect(groups[0].topics.map((item) => item.id)).toEqual(['a2', 'a1']);
    expect(groups[1].topics.map((item) => item.id)).toEqual(['b1']);
  });

  it('has no groups without topics', () => {
    expect(groupChannelRunTopicsByChannel([])).toEqual([]);
  });
});

describe('getChannelRunTopicIdFromPath', () => {
  it('reads the topic from a Channel run topic URL, with or without a workspace slug', () => {
    expect(getChannelRunTopicIdFromPath('/agent/agt_1/channel-topic/tpc_1')).toBe('tpc_1');
    expect(getChannelRunTopicIdFromPath('/acme/agent/agt_1/channel-topic/tpc_1/')).toBe('tpc_1');
    expect(
      getChannelRunTopicIdFromPath('/_dangerous_local_dev_proxy/agent/agt_1/channel-topic/tpc_1'),
    ).toBe('tpc_1');
  });

  it('ignores other Agent pages', () => {
    expect(getChannelRunTopicIdFromPath('/agent/agt_1/topics')).toBeUndefined();
    expect(getChannelRunTopicIdFromPath('/agent/agt_1/channel')).toBeUndefined();
    expect(getChannelRunTopicIdFromPath('/agent/agt_1/visitor/tpc_1')).toBeUndefined();
  });
});
