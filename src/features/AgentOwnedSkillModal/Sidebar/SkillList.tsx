'use client';

import { DEFAULT_USER_AVATAR_URL } from '@lobechat/const';
import { Avatar, Empty, Flexbox, Text } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { memo, type ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import AsyncError from '@/components/AsyncError';
import NavItem from '@/features/NavPanel/components/NavItem';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import { useNavItemMetrics } from '@/features/NavPanel/density';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useActiveRouteParams } from '@/hooks/useActiveRouteParams';
import type { AgentSkillSidebarGroupBy } from '@/store/global/initialState';

import {
  type AgentSkillFilter,
  type AgentSkillGroup,
  type AgentSkillItem,
  filterSkillItems,
  groupSkillItemsByAgent,
  groupSkillItemsByUser,
} from './skillItems';
import { useSkillAuthors } from './useSkillAuthors';
import { useSkillItems } from './useSkillItems';

interface SkillRowProps {
  active: boolean;
  /** Off under an agent's own section, whose header already shows the agent. */
  showAgent: boolean;
  skill: AgentSkillItem;
}

const SkillRow = memo<SkillRowProps>(({ active, showAgent, skill }) => (
  <WorkspaceLink to={`/skills/${skill.id}`}>
    <NavItem
      active={active}
      icon={SkillsIcon}
      title={skill.name}
      slots={
        showAgent
          ? {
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
            }
          : undefined
      }
    />
  </WorkspaceLink>
));

SkillRow.displayName = 'AgentOwnedSkillSidebarRow';

interface GroupHeaderProps {
  avatar?: ReactNode;
  count: number;
  label: string;
}

const GroupHeader = memo<GroupHeaderProps>(({ avatar, count, label }) => {
  const metrics = useNavItemMetrics();
  return (
    <Flexbox horizontal align={'center'} gap={6} paddingBlock={4} paddingInline={8}>
      {avatar}
      <Text ellipsis color={metrics.sectionLabelColor} fontSize={12} weight={500}>
        {label}
      </Text>
      <Text color={metrics.sectionLabelColor} fontSize={12}>
        {count}
      </Text>
    </Flexbox>
  );
});

GroupHeader.displayName = 'AgentOwnedSkillSidebarGroupHeader';

interface SkillListProps extends AgentSkillFilter {
  groupBy: AgentSkillSidebarGroupBy;
  /** Other lists stand above: the flat list gets a title, and an empty one says nothing. */
  secondary?: boolean;
}

/**
 * Every agent-owned skill the user can see, narrowed by the filter bar and
 * sectioned by agent or by the member who created the agent (or flat), with
 * the open one highlighted: the body of the skill page's sidebar. Outside an
 * agent's section each row carries the owning agent's avatar on its right.
 */
const SkillList = memo<SkillListProps>(({ agentId, groupBy, keyword, secondary }) => {
  const { t } = useTranslation('chat');
  const { id: activeId } = useActiveRouteParams<{ id: string }>();
  const { error, isLoading, items, mutate } = useSkillItems();

  const visible = useMemo(
    () => (items ? filterSkillItems(items, { agentId, keyword }) : []),
    [items, agentId, keyword],
  );

  const authors = useSkillAuthors(groupBy === 'user');
  const groups = useMemo<AgentSkillGroup[] | undefined>(() => {
    if (groupBy === 'agent') return groupSkillItemsByAgent(visible);
    if (groupBy === 'user')
      return groupSkillItemsByUser(visible, (userId) => authors.get(userId)?.name ?? undefined);
    return undefined;
  }, [authors, groupBy, visible]);

  if (!items && error)
    return (
      <Flexbox paddingInline={4}>
        <AsyncError
          error={error}
          title={t('agentOwnedSkill.sidebar.loadError')}
          variant="inline"
          onRetry={() => mutate()}
        />
      </Flexbox>
    );
  if (!items && isLoading) return <SkeletonList paddingBlock={8} />;
  if (secondary && visible.length === 0) return null;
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

  if (!groups)
    return (
      <Flexbox gap={1}>
        {secondary && (
          <GroupHeader count={visible.length} label={t('agentOwnedSkill.sidebar.agentSkills')} />
        )}
        {visible.map((skill) => (
          <SkillRow showAgent active={skill.id === activeId} key={skill.id} skill={skill} />
        ))}
      </Flexbox>
    );

  return (
    <Flexbox gap={12}>
      {groups.map((group) => {
        const author =
          group.kind === 'user' && group.userId ? authors.get(group.userId) : undefined;
        return (
          <Flexbox gap={1} key={group.key}>
            {group.kind === 'agent' ? (
              <GroupHeader
                count={group.skills.length}
                label={group.agent.agentName}
                avatar={
                  <AgentAvatar
                    agentId={group.agent.agentId}
                    avatar={group.agent.agentAvatar}
                    background={group.agent.agentBackgroundColor ?? undefined}
                    name={group.agent.agentName}
                    size={16}
                  />
                }
              />
            ) : (
              <GroupHeader
                avatar={<Avatar avatar={author?.avatar || DEFAULT_USER_AVATAR_URL} size={16} />}
                count={group.skills.length}
                label={author?.name || t('agentOwnedSkill.sidebar.unknownUser')}
              />
            )}
            {group.skills.map((skill) => (
              <SkillRow
                active={skill.id === activeId}
                key={skill.id}
                showAgent={group.kind === 'user'}
                skill={skill}
              />
            ))}
          </Flexbox>
        );
      })}
    </Flexbox>
  );
});

SkillList.displayName = 'AgentOwnedSkillSidebarList';

export default SkillList;
