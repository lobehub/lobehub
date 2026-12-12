'use client';

import { Empty, Flexbox, Text } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { SparklesIcon } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import AgentAvatar from '@/components/AgentAvatar';
import AsyncError from '@/components/AsyncError';
import NavItem from '@/features/NavPanel/components/NavItem';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import { useNavItemMetrics } from '@/features/NavPanel/density';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useClientDataSWR } from '@/libs/swr';
import { agentSkillService } from '@/services/skill';
import { ALL_AGENT_OWNED_SKILLS_SWR_KEY } from '@/store/agentOwnedSkill';

import { groupSkillsByAgent } from './groupByAgent';

/**
 * Every agent-owned skill the user can see, grouped under its agent, with the
 * open one highlighted: the body of the skill page's sidebar.
 */
const SkillList = memo(() => {
  const { t } = useTranslation('chat');
  const { id: activeId } = useParams<{ id: string }>();
  const metrics = useNavItemMetrics();
  const { data, error, isLoading, mutate } = useClientDataSWR(ALL_AGENT_OWNED_SKILLS_SWR_KEY, () =>
    agentSkillService.listAllAgentOwned(),
  );

  const groups = useMemo(
    () => (data ? groupSkillsByAgent(data, t('untitledAgent')) : []),
    [data, t],
  );

  if (!data && error)
    return (
      <Flexbox paddingInline={8}>
        <AsyncError
          error={error}
          title={t('agentOwnedSkill.sidebar.loadError')}
          variant="inline"
          onRetry={() => mutate()}
        />
      </Flexbox>
    );
  if (!data && isLoading) return <SkeletonList paddingBlock={8} />;
  if (groups.length === 0)
    return (
      <Empty
        description={t('agentOwnedSkill.sidebar.empty')}
        icon={SkillsIcon}
        style={{ paddingBlock: 24 }}
      />
    );

  return (
    <Flexbox gap={12} paddingBlock={8} paddingInline={4}>
      {groups.map((group) => (
        <Flexbox gap={1} key={group.agentId}>
          <Flexbox horizontal align={'center'} gap={6} paddingBlock={4} paddingInline={8}>
            <AgentAvatar
              agentId={group.agentId}
              avatar={group.agentAvatar}
              background={group.agentBackgroundColor ?? undefined}
              name={group.agentName}
              size={16}
            />
            <Text ellipsis color={metrics.sectionLabelColor} fontSize={12} weight={500}>
              {group.agentName}
            </Text>
          </Flexbox>
          {group.skills.map((skill) => (
            <WorkspaceLink key={skill.id} to={`/skills/${skill.id}`}>
              <NavItem active={skill.id === activeId} icon={SparklesIcon} title={skill.name} />
            </WorkspaceLink>
          ))}
        </Flexbox>
      ))}
    </Flexbox>
  );
});

SkillList.displayName = 'AgentOwnedSkillSidebarList';

export default SkillList;
