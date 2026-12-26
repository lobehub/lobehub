import { describe, expect, it } from 'vitest';

import { channelRunTopicUrl } from './channelRunTopicUrl';

const run = {
  channel: { id: 'chn_1', projectId: null, title: 'Dataset' },
  id: 'tpc_1',
  thread: { id: 'cht_1', title: null },
};

describe('channelRunTopicUrl', () => {
  it("opens a run at the Agent's topic page, like its own topics", () => {
    expect(channelRunTopicUrl('agt_1', run)).toBe('/agent/agt_1/tpc_1');
  });

  it("leads a guest's run to where it was asked in the Channel", () => {
    expect(channelRunTopicUrl('agt_1', { ...run, forGuest: true })).toBe(
      '/channels/chn_1/threads/cht_1',
    );
  });
});
