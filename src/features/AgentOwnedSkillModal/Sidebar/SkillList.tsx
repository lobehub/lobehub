'use client';

import { Empty, Flexbox } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import AgentAvatar from '@/components/AgentAvatar';
import AsyncError from '@/components/AsyncError';
import NavItem from '@/features/NavPanel/components/NavItem';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';

import { type AgentSkillFilter, filterSkillItems } from './skillItems';
import { useSkillItems } from './useSkillItems';

/**
 * Every agent-owned skill the user can see, narrowed by the filter bar, with
 * the open one highlighted: the body of the skill page's sidebar. Each row
 * carries the owning agent's avatar on its right.
 */
const SkillList = memo<AgentSkillFilter>(({ agentId, keyword }) => {
  const { t } = useTranslation('chat');
  const { id: activeId } = useParams<{ id: string }>();
  const { error, isLoading, items, mutate } = useSkillItems();

  const visible = useMemo(
    () => (items ? filterSkillItems(items, { agentId, keyword }) : []),
    [items, agentId, keyword],
  );

  if (!items && error)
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
  if (!items && isLoading) return <SkeletonList paddingBlock={8} />;
  if (!items || items.length === 0)
    return (
      <Empty
        description={t('agentOwnedSkill.sidebar.empty')}
        icon={SkillsIcon}
        style={{ paddingBlock: 24 }}
      />
    );
  if (visible.length === 0)
    return (
      <Empty
        description={t('agentOwnedSkill.sidebar.noMatch')}
        icon={SkillsIcon}
        style={{ paddingBlock: 24 }}
      />
    );

  return (
    <Flexbox gap={1} paddingBlock={4} paddingInline={4}>
      {visible.map((skill) => (
        <WorkspaceLink key={skill.id} to={`/skills/${skill.id}`}>
          <NavItem
            active={skill.id === activeId}
            icon={SkillsIcon}
            title={skill.name}
            slots={{
              titleSuffix: (
                <Flexbox flex={'none'} title={skill.agentName}>
                  <AgentAvatar
                    agentId={skill.agentId}
                    avatar={skill.agentAvatar}
                    background={skill.agentBackgroundColor ?? undefined}
                    name={skill.agentName}
                    size={18}
                  />
                </Flexbox>
              ),
            }}
          />
        </WorkspaceLink>
      ))}
    </Flexbox>
  );
});

SkillList.displayName = 'AgentOwnedSkillSidebarList';

export default SkillList;
