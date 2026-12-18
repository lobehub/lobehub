'use client';

import { AccordionRoot, Flexbox, Text } from '@lobehub/ui';
import { ChevronLeftIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import Agent from '@/features/AgentSidebar/Header/Agent';
import { useNavigateToAgentTopics } from '@/features/AgentSidebar/Topic/hooks/useTopicNavigation';
import NavItem from '@/features/NavPanel/components/NavItem';
import SideBarLayout from '@/features/NavPanel/SideBarLayout';
import ToggleLeftPanelButton from '@/features/NavPanel/ToggleLeftPanelButton';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { useActiveRouteParams } from '@/hooks/useActiveRouteParams';

import ChannelGroup, { COUNT_STYLE } from './ChannelGroup';
import { getChannelRunTopicIdFromPath, groupChannelRunTopicsByChannel } from './channelGroups';
import { useChannelRunTopics } from './useChannelRunTopics';

/**
 * Replaces the Agent's topic sidebar while a Channel run topic is open: the Agent's Channel run
 * topics the viewer may read, grouped by Channel, so they can be read one after another. Like the
 * share visitors' sidebar, every Channel starts expanded and collapsing one is remembered while
 * the page stays open.
 */
const ChannelRunTopicSidebarNav = () => {
  const { t } = useTranslation('topic');
  const agentId = useActiveRouteParams().aid!;
  const { pathname } = useActiveLocation();
  const navigateToAgentTopics = useNavigateToAgentTopics();
  const { error, loading, retry, topics } = useChannelRunTopics(agentId, true);
  const groups = useMemo(() => groupChannelRunTopicsByChannel(topics), [topics]);
  // Read from the active tab's URL: on desktop the sidebar sits outside the tab's router.
  const activeTopicId = getChannelRunTopicIdFromPath(pathname);
  const activeChannelId = groups.find((group) =>
    group.topics.some((topic) => topic.id === activeTopicId),
  )?.channel.id;
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [revealedChannelId, setRevealedChannelId] = useState<string>();

  // Opening a topic reveals it inside its Channel group, once per Channel so the group can still be
  // collapsed afterwards.
  if (activeChannelId && activeChannelId !== revealedChannelId) {
    setRevealedChannelId(activeChannelId);
    if (collapsed.includes(activeChannelId))
      setCollapsed(collapsed.filter((id) => id !== activeChannelId));
  }

  const expanded = groups.map((group) => group.channel.id).filter((id) => !collapsed.includes(id));

  return (
    <SideBarLayout
      body={
        <Flexbox gap={4} paddingInline={4}>
          <Flexbox horizontal align={'center'} gap={4} paddingBlock={4} paddingInline={8}>
            <Text fontSize={12} type={'secondary'} weight={500}>
              {t('channelRunTopics.sidebarTitle')}
            </Text>
            {topics.length > 0 && (
              <Text fontSize={11} style={COUNT_STYLE} type={'secondary'}>
                {topics.length}
              </Text>
            )}
          </Flexbox>
          {error && groups.length === 0 ? (
            <AsyncError error={error} variant={'inline'} onRetry={retry} />
          ) : !loading && groups.length === 0 ? (
            <Text fontSize={12} style={{ paddingInline: 8 }} type={'secondary'}>
              {t('channelRunTopics.empty')}
            </Text>
          ) : (
            <AccordionRoot
              indicatorPlacement="inline"
              style={{ gap: 2 }}
              value={expanded}
              onValueChange={(next) => {
                const open = next as string[];
                setCollapsed(
                  groups.map((group) => group.channel.id).filter((id) => !open.includes(id)),
                );
              }}
            >
              {groups.map((group) => (
                <ChannelGroup
                  activeTopicId={activeTopicId}
                  agentId={agentId}
                  group={group}
                  key={group.channel.id}
                />
              ))}
            </AccordionRoot>
          )}
        </Flexbox>
      }
      header={
        <>
          <Flexbox horizontal align={'center'} paddingBlock={8} paddingInline={4}>
            <NavItem
              as={'button'}
              flex={1}
              icon={ChevronLeftIcon}
              style={{ textAlign: 'start' }}
              title={t('channelRunTopics.backToTopics')}
              onClick={() => navigateToAgentTopics(agentId, 'channel')}
            />
            <ToggleLeftPanelButton drawerOnly />
          </Flexbox>
          <Flexbox horizontal paddingBlock={'0 8px'} paddingInline={6}>
            <Agent />
          </Flexbox>
        </>
      }
    />
  );
};

export default ChannelRunTopicSidebarNav;
