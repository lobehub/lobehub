'use client';

import { AGENT_CHANNEL_RUN_TOPIC_URL } from '@lobechat/const';
import {
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
  Flexbox,
  Icon,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { Hash } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { ICON_SIZE } from '@/const/iconSize';
import { channelRunTopicTitle } from '@/features/AgentTopicManager/utils';
import NavItem from '@/features/NavPanel/components/NavItem';
import SectionTitle, { useSectionTriggerStyle } from '@/features/NavPanel/components/SectionTitle';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';

import type { ChannelRunTopicGroup } from './channelGroups';
import RequesterAvatar from './RequesterAvatar';

export const COUNT_STYLE = { fontVariantNumeric: 'tabular-nums' } as const;

/** One Channel's run topics as a collapsible group: `# channel` header, one row per run. */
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

export default ChannelGroup;
