'use client';

import { AccordionRoot, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';

import ChannelGroup from './ChannelGroup';
import { useChannelRunTopicListGroups } from './useChannelRunTopicListGroups';

/**
 * The Agent's Channel run topics as `# channel` groups at the end of the sidebar topic list,
 * shown while the topic filter's 「Channel」 source is picked in a mode with no time axis
 * (project, status, agent, device) or a project-scoped list; the time and flat modes place them
 * among the Agent's own topics instead (`useSidebarChannelRunTopics`). They are other members'
 * runs, fit no status or project axis, and are not in the Agent's own topic count or full list.
 * Opening a run switches the sidebar to {@link ChannelRunTopicSidebarNav}, so no row is active.
 */
const ChannelRunTopicListGroups = ({ agentId }: { agentId: string }) => {
  const { t } = useTranslation('topic');
  const { error, expandedKeys, groups, loading, retry, setExpandedKeys } =
    useChannelRunTopicListGroups(agentId);

  if (error && groups.length === 0)
    return <AsyncError error={error} variant={'inline'} onRetry={retry} />;
  // Nothing while loading: a skeleton would flash under the already rendered topic list.
  if (loading && groups.length === 0) return null;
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
      value={expandedKeys}
      onValueChange={(next) => setExpandedKeys(next as string[])}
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

export default ChannelRunTopicListGroups;
