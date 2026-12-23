'use client';

import { AccordionRoot, Flexbox } from '@lobehub/ui';
import { MoreHorizontal } from 'lucide-react';
import { type ComponentType, memo, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { type SidebarTopicGroup } from '@/features/ChannelRunTopics/mergeIntoTopicList';
import NavItem from '@/features/NavPanel/components/NavItem';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import { useTopicGroupCollapse } from '@/hooks/useTopicGroupCollapse';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';

import { useScrollActiveTopicIntoView } from '../hooks/useScrollActiveTopicIntoView';
import { useSidebarTopicGroups } from '../hooks/useSidebarTopicGroups';
import { useNavigateToAgentTopics } from '../hooks/useTopicNavigation';

export interface GroupItemComponentProps {
  expanded: boolean;
  /** `rows` is set in time mode when the Agent's Channel runs fall in the group. */
  group: SidebarTopicGroup;
}

interface GroupedAccordionProps {
  GroupItem: ComponentType<GroupItemComponentProps>;
}

const GroupedAccordion = memo<GroupedAccordionProps>(({ GroupItem }) => {
  const { t } = useTranslation('chat');
  const navigateToAgentTopics = useNavigateToAgentTopics();
  const { groups: groupTopics, scoped, topicGroupMode } = useSidebarTopicGroups();

  const [hasMore, isExpandingPageSize, activeAgentId, agentActiveTopicId] = useChatStore((s) => [
    topicSelectors.hasMoreTopicsForSidebar(s),
    topicSelectors.isExpandingPageSize(s),
    s.activeAgentId,
    s.activeTopicId,
  ]);

  const activeTopicId = scoped.scope ? scoped.activeTopicId : agentActiveTopicId;
  const groupIds = useMemo(() => groupTopics.map((group) => group.id), [groupTopics]);
  const { expandedKeys, setExpandedKeys } = useTopicGroupCollapse(topicGroupMode, groupIds);
  const activeGroupId = useMemo(
    () =>
      activeTopicId
        ? groupTopics.find((group) => group.children.some((topic) => topic.id === activeTopicId))
            ?.id
        : undefined,
    [activeTopicId, groupTopics],
  );
  const expandedActiveTargetRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!activeTopicId || !activeGroupId) return;

    const target = `${activeTopicId}:${activeGroupId}`;
    if (expandedActiveTargetRef.current === target) return;
    expandedActiveTargetRef.current = target;

    if (!expandedKeys.includes(activeGroupId)) {
      setExpandedKeys([...expandedKeys, activeGroupId]);
    }
  }, [activeGroupId, activeTopicId, expandedKeys, setExpandedKeys]);

  const listReady = useMemo(
    () => `${groupIds.join(':')}|${expandedKeys.join(':')}`,
    [expandedKeys, groupIds],
  );
  const listRef = useScrollActiveTopicIntoView(activeTopicId, listReady);

  return (
    <Flexbox gap={2} ref={listRef}>
      <AccordionRoot
        indicatorPlacement="inline"
        style={{ gap: 2 }}
        value={expandedKeys}
        onValueChange={(next) => setExpandedKeys(next as string[])}
      >
        {groupTopics.map((group) => (
          <GroupItem expanded={expandedKeys.includes(group.id)} group={group} key={group.id} />
        ))}
      </AccordionRoot>
      {scoped.scope && scoped.hasMore && (
        <NavItem icon={MoreHorizontal} title={t('topic.viewAll')} onClick={scoped.loadMore} />
      )}
      {!scoped.scope && isExpandingPageSize && <SkeletonList rows={3} />}
      {!scoped.scope && hasMore && !isExpandingPageSize && activeAgentId && (
        <NavItem
          icon={MoreHorizontal}
          title={t('topic.viewAll')}
          onClick={() => navigateToAgentTopics(activeAgentId)}
        />
      )}
    </Flexbox>
  );
});

GroupedAccordion.displayName = 'GroupedAccordion';

export default GroupedAccordion;
