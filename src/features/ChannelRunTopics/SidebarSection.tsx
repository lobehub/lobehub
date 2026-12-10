'use client';

import {
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionRoot,
  AccordionTrigger,
  Flexbox,
  Text,
} from '@lobehub/ui';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import SectionTitle, { useSectionTriggerStyle } from '@/features/NavPanel/components/SectionTitle';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';

import ChannelGroup, { COUNT_STYLE } from './ChannelGroup';
import { groupChannelRunTopicsByChannel } from './channelGroups';
import { useChannelRunTopics } from './useChannelRunTopics';

interface ChannelRunTopicsSectionProps {
  agentId: string;
  itemKey: string;
}

/**
 * The Agent's Channel run topics the viewer may read, as a section of the Agent sidebar below its
 * own topics, grouped by Channel. Mounted only while the sidebar's 「Channel」 source is picked.
 * Opening a run switches the sidebar to {@link ChannelRunTopicSidebarNav}, so no row here is ever
 * active. Every Channel starts expanded; collapsing one is remembered while the page stays open.
 */
const ChannelRunTopicsSection = ({ agentId, itemKey }: ChannelRunTopicsSectionProps) => {
  const { t } = useTranslation('topic');
  const sectionTriggerStyle = useSectionTriggerStyle();
  const { error, loading, retry, topics } = useChannelRunTopics(agentId, true);
  const groups = useMemo(() => groupChannelRunTopicsByChannel(topics), [topics]);
  const [collapsed, setCollapsed] = useState<string[]>([]);

  const expanded = groups.map((group) => group.channel.id).filter((id) => !collapsed.includes(id));

  const renderBody = () => {
    if (error && groups.length === 0)
      return <AsyncError error={error} variant={'inline'} onRetry={retry} />;
    if (loading && groups.length === 0) return <SkeletonList rows={3} />;
    if (groups.length === 0)
      return (
        <Text fontSize={12} style={{ paddingBlock: 4, paddingInline: 8 }} type={'secondary'}>
          {t('channelRunTopics.empty')}
        </Text>
      );

    return (
      <AccordionRoot
        indicatorPlacement="inline"
        style={{ gap: 2 }}
        value={expanded}
        onValueChange={(next) => {
          const open = next as string[];
          setCollapsed(groups.map((group) => group.channel.id).filter((id) => !open.includes(id)));
        }}
      >
        {groups.map((group) => (
          <ChannelGroup
            activeTopicId={undefined}
            agentId={agentId}
            group={group}
            key={group.channel.id}
          />
        ))}
      </AccordionRoot>
    );
  };

  return (
    <AccordionItem value={itemKey}>
      <AccordionHeader>
        <AccordionTrigger style={sectionTriggerStyle}>
          <Flexbox horizontal align="center" gap={4}>
            <SectionTitle>{t('channelRunTopics.sidebarTitle')}</SectionTitle>
            {topics.length > 0 && (
              <Text fontSize={11} style={COUNT_STYLE} type="secondary">
                {topics.length}
              </Text>
            )}
          </Flexbox>
        </AccordionTrigger>
      </AccordionHeader>
      <AccordionPanel contentStyle={{ padding: 0 }}>{renderBody()}</AccordionPanel>
    </AccordionItem>
  );
};

export default ChannelRunTopicsSection;
