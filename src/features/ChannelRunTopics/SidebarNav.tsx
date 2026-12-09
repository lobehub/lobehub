'use client';

import { AGENT_CHANNEL_RUN_TOPIC_URL } from '@lobechat/const';
import {
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionRoot,
  AccordionTrigger,
  Flexbox,
  Icon,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { ChevronLeftIcon, Hash } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import AsyncError from '@/components/AsyncError';
import { ICON_SIZE } from '@/const/iconSize';
import Agent from '@/features/AgentSidebar/Header/Agent';
import { useNavigateToAgentTopics } from '@/features/AgentSidebar/Topic/hooks/useTopicNavigation';
import { channelRunTopicTitle } from '@/features/AgentTopicManager/utils';
import NavItem from '@/features/NavPanel/components/NavItem';
import SectionTitle, { useSectionTriggerStyle } from '@/features/NavPanel/components/SectionTitle';
import SideBarLayout from '@/features/NavPanel/SideBarLayout';
import ToggleLeftPanelButton from '@/features/NavPanel/ToggleLeftPanelButton';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { useActiveRouteParams } from '@/hooks/useActiveRouteParams';

import {
  type ChannelRunTopicGroup,
  getChannelRunTopicIdFromPath,
  groupChannelRunTopicsByChannel,
} from './channelGroups';
import RequesterAvatar from './RequesterAvatar';
import { useChannelRunTopics } from './useChannelRunTopics';

const COUNT_STYLE = { fontVariantNumeric: 'tabular-nums' } as const;

const ChannelGroup = ({
  activeTopicId,
  agentId,
  group,
}: {
  activeTopicId: string | undefined;
  agentId: string;
  group: ChannelRunTopicGroup;
}) => {
  const { t } = useTranslation('topic');
  const sectionTriggerStyle = useSectionTriggerStyle();
  const navigate = useWorkspaceAwareNavigate();
  const workspaceSlug = useActiveWorkspaceSlug();

  return (
    <AccordionItem value={group.channel.id}>
      <AccordionHeader>
        <AccordionTrigger style={sectionTriggerStyle}>
          <Flexbox horizontal align={'center'} gap={6} height={24} style={{ minWidth: 0 }}>
            <Icon color={cssVar.colorTextDescription} icon={Hash} size={ICON_SIZE.sm} />
            <SectionTitle>{group.channel.title}</SectionTitle>
            <Text fontSize={11} style={COUNT_STYLE} type={'secondary'}>
              {group.topics.length}
            </Text>
          </Flexbox>
        </AccordionTrigger>
      </AccordionHeader>
      <AccordionPanel contentStyle={{ padding: 0 }}>
        <Flexbox gap={1} paddingBlock={1}>
          {group.topics.map((topic) => {
            const path = AGENT_CHANNEL_RUN_TOPIC_URL(agentId, topic.id);
            const requesterName = topic.requester?.name || t('channelRunTopics.unknownRequester');
            const title = channelRunTopicTitle(topic) || t('channelRunTopics.untitled');
            return (
              <NavItem
                titleMarquee
                active={topic.id === activeTopicId}
                href={buildWorkspaceAwarePath(path, workspaceSlug)}
                key={topic.id}
                title={title}
                titleColor={cssVar.colorText}
                description={
                  topic.thread?.title ? (
                    <Flexbox style={{ overflow: 'hidden' }}>
                      <Text ellipsis fontSize={12} style={{ color: cssVar.colorTextDescription }}>
                        {`› ${topic.thread.title}`}
                      </Text>
                    </Flexbox>
                  ) : undefined
                }
                icon={
                  <RequesterAvatar name={requesterName} requester={topic.requester} size={16} />
                }
                onClick={() => navigate(path)}
              />
            );
          })}
        </Flexbox>
      </AccordionPanel>
    </AccordionItem>
  );
};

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
          <Flexbox paddingBlock={'0 8px'} paddingInline={6}>
            <Agent />
          </Flexbox>
        </>
      }
    />
  );
};

export default ChannelRunTopicSidebarNav;
