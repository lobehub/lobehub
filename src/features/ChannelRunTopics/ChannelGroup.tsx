'use client';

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

import { ICON_SIZE } from '@/const/iconSize';
import SectionTitle, { useSectionTriggerStyle } from '@/features/NavPanel/components/SectionTitle';

import type { ChannelRunTopicGroup } from './channelGroups';
import ChannelRunTopicItem from './ChannelRunTopicItem';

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
  const sectionTriggerStyle = useSectionTriggerStyle();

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
          {group.topics.map((topic) => (
            <ChannelRunTopicItem
              active={topic.id === activeTopicId}
              agentId={agentId}
              key={topic.id}
              topic={topic}
            />
          ))}
        </Flexbox>
      </AccordionPanel>
    </AccordionItem>
  );
};

export default ChannelGroup;
