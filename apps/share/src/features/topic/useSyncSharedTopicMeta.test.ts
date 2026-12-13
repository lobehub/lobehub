/**
 * @vitest-environment happy-dom
 */
import { agentDisplayName } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useAgentGroupStore } from '@/store/agentGroup';
import { type SharedTopicData } from '@/types/topic';

import { useSyncSharedTopicMeta } from './useSyncSharedTopicMeta';

const baseData: SharedTopicData = {
  agentId: null,
  groupId: null,
  shareId: 'share-1',
  title: 'Shared topic',
  topicId: 'tpc_1',
  visibility: 'link',
};

describe('useSyncSharedTopicMeta', () => {
  beforeEach(() => {
    act(() => {
      useAgentStore.setState({ agentMap: {} });
      useAgentGroupStore.setState({ groupMap: {} });
    });
  });

  it('syncs the personal name of a runtime-backed agent whose title is empty', () => {
    const data: SharedTopicData = {
      ...baseData,
      agentId: 'agt_claude',
      agentMeta: {
        avatar: 'agent-avatar:mug:magenta',
        backgroundColor: null,
        name: "Bryan's Claude",
        slug: 'shade-mysterious-public',
        title: '',
      },
    };

    renderHook(() => useSyncSharedTopicMeta(data));

    const meta = agentSelectors.getAgentMetaById('agt_claude')(useAgentStore.getState());
    expect(meta.avatar).toBe('agent-avatar:mug:magenta');
    expect(agentDisplayName(meta, 'Untitled agent')).toBe("Bryan's Claude");
  });

  it('keeps the title of a regular agent without a personal name', () => {
    const data: SharedTopicData = {
      ...baseData,
      agentId: 'agt_regular',
      agentMeta: { avatar: '🤖', name: null, title: 'Writing Assistant' },
    };

    renderHook(() => useSyncSharedTopicMeta(data));

    const meta = agentSelectors.getAgentMetaById('agt_regular')(useAgentStore.getState());
    expect(agentDisplayName(meta, 'Untitled agent')).toBe('Writing Assistant');
  });

  it('syncs group member names into the agent map and group detail', () => {
    const data: SharedTopicData = {
      ...baseData,
      groupId: 'grp_1',
      groupMeta: {
        members: [
          { avatar: null, backgroundColor: null, id: 'agt_a', name: 'Alice', title: '' },
          { avatar: null, backgroundColor: null, id: 'agt_b', name: null, title: 'Reviewer' },
        ],
        title: 'Team',
      },
    };

    renderHook(() => useSyncSharedTopicMeta(data));

    const state = useAgentStore.getState();
    expect(agentDisplayName(agentSelectors.getAgentMetaById('agt_a')(state))).toBe('Alice');
    expect(agentDisplayName(agentSelectors.getAgentMetaById('agt_b')(state))).toBe('Reviewer');
    expect(useAgentGroupStore.getState().groupMap.grp_1?.agents?.map((a) => a.name)).toEqual([
      'Alice',
      null,
    ]);
  });
});
