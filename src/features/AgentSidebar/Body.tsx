import { AccordionRoot, Flexbox } from '@lobehub/ui';
import React, { memo, useCallback, useMemo } from 'react';

import ChannelRunTopicsSection from '@/features/ChannelRunTopics/SidebarSection';
import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';
import { useAgentStore } from '@/store/agent';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

import Topic from './Topic';
import { useAgentTopicSources } from './Topic/hooks/useAgentTopicSources';

export enum ChatSidebarKey {
  ChannelRunTopics = 'channelRunTopics',
  Topic = 'topic',
}

const DEFAULT_EXPANDED: Record<string, boolean> = {
  [ChatSidebarKey.ChannelRunTopics]: true,
  [ChatSidebarKey.Topic]: true,
};

const Body = memo(() => {
  const agentId = useAgentStore((s) => s.activeAgentId);
  // Per-agent expand/collapse state, so switching agents remembers each one's
  // own sidebar layout instead of sharing a single (uncontrolled) accordion.
  const sections = useGlobalStore(systemStatusSelectors.agentSidebarSections(agentId));
  const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);
  const { sources } = useAgentTopicSources();
  const channelsEnabled = useChannelsEnabled();
  const showChannelRunTopics = channelsEnabled && sources.includes('channel');

  const expandedKeys = useMemo(() => {
    const resolved = { ...DEFAULT_EXPANDED, ...sections };
    return Object.keys(resolved).filter((key) => resolved[key]);
  }, [sections]);

  const handleExpandedChange = useCallback(
    (keys: string[]) => {
      if (!agentId) return;
      updateSystemStatus({
        expandAgentSidebarSectionsByAgent: {
          [agentId]: {
            [ChatSidebarKey.ChannelRunTopics]: keys.includes(ChatSidebarKey.ChannelRunTopics),
            [ChatSidebarKey.Topic]: keys.includes(ChatSidebarKey.Topic),
          },
        },
      });
    },
    [agentId, updateSystemStatus],
  );

  return (
    <Flexbox paddingInline={4}>
      <AccordionRoot
        indicatorPlacement="inline"
        style={{ gap: 8 }}
        value={expandedKeys}
        onValueChange={(next) => handleExpandedChange(next as string[])}
      >
        <Topic
          expanded={expandedKeys.includes(ChatSidebarKey.Topic)}
          itemKey={ChatSidebarKey.Topic}
        />
        {agentId && showChannelRunTopics && (
          <ChannelRunTopicsSection agentId={agentId} itemKey={ChatSidebarKey.ChannelRunTopics} />
        )}
      </AccordionRoot>
    </Flexbox>
  );
});

export default Body;
