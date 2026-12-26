'use client';

import { Flexbox } from '@lobehub/ui';
import { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { NavPanelPortal } from '@/features/NavPanel/NavPanelPortal';
import SideBarHeaderLayout from '@/features/NavPanel/SideBarHeaderLayout';
import SideBarLayout from '@/features/NavPanel/SideBarLayout';
import SidebarSections from '@/features/SkillSync/SidebarSections';
import SyncNavItem from '@/features/SkillSync/SyncNavItem';
import { useSkillSections } from '@/features/SkillSync/useSkillSections';
import { useSkillSync, useSkillSyncUpdates } from '@/features/SkillSync/useSkillSync';
import { useGlobalStore } from '@/store/global';
import type { AgentSkillSidebarGroupBy } from '@/store/global/initialState';
import { systemStatusSelectors } from '@/store/global/selectors';

import FilterBar from './FilterBar';
import SkillList from './SkillList';
import { useSkillItems } from './useSkillItems';

const Header = memo(() => {
  const { t } = useTranslation('chat');
  return <SideBarHeaderLayout left={t('agentOwnedSkill.sidebar.title')} />;
});

Header.displayName = 'AgentOwnedSkillSidebarHeader';

/**
 * The Skills page's own sidebar, not the home nav: the way to the sync page, the
 * library's skills, and every agent's own.
 */
const AgentOwnedSkillSidebar = () => {
  const [keyword, setKeyword] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState<string>();
  const { owners } = useSkillItems();
  const canGroupByUser = !!useActiveWorkspaceId();
  const [savedGroupBy, updateSystemStatus] = useGlobalStore((s) => [
    systemStatusSelectors.agentSkillSidebarGroupBy(s),
    s.updateSystemStatus,
  ]);
  // In personal mode every agent is the viewer's own, so "by member" would be one section.
  const groupBy = savedGroupBy === 'user' && !canGroupByUser ? 'agent' : savedGroupBy;
  const setGroupBy = useCallback(
    (next: AgentSkillSidebarGroupBy) =>
      updateSystemStatus({ agentSkillSidebarGroupBy: next }, 'updateAgentSkillSidebarGroupBy'),
    [updateSystemStatus],
  );

  // An agent that no longer owns a skill drops out of the filter instead of emptying the list.
  const agentId = owners.some((owner) => owner.agentId === selectedAgentId)
    ? selectedAgentId
    : undefined;

  useSkillSyncUpdates();
  const { available: synced } = useSkillSync();
  const { library } = useSkillSections(keyword);
  // Filtering by an agent asks for that agent's skills alone.
  const showSections = !agentId && library.length > 0;

  return (
    <NavPanelPortal navKey="skills">
      <SideBarLayout
        body={
          <Flexbox gap={12} paddingBlock={4} paddingInline={4}>
            <SyncNavItem />
            {showSections && <SidebarSections library={library} synced={synced} />}
            <SkillList
              agentId={agentId}
              groupBy={groupBy}
              keyword={keyword}
              secondary={showSections}
            />
          </Flexbox>
        }
        header={
          <Flexbox>
            <Header />
            <FilterBar
              agentId={agentId}
              canGroupByUser={canGroupByUser}
              groupBy={groupBy}
              keyword={keyword}
              owners={owners}
              onAgentChange={setSelectedAgentId}
              onGroupByChange={setGroupBy}
              onKeywordChange={setKeyword}
            />
          </Flexbox>
        }
      />
    </NavPanelPortal>
  );
};

export default AgentOwnedSkillSidebar;
