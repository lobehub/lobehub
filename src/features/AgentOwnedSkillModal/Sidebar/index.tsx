'use client';

import { Flexbox } from '@lobehub/ui';
import { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { NavPanelPortal } from '@/features/NavPanel/NavPanelPortal';
import SideBarHeaderLayout from '@/features/NavPanel/SideBarHeaderLayout';
import SideBarLayout from '@/features/NavPanel/SideBarLayout';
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

/** The skill page's own sidebar (`/skills/:id`): every agent's skills, not the home nav. */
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

  return (
    <NavPanelPortal navKey="skills">
      <SideBarLayout
        body={<SkillList agentId={agentId} groupBy={groupBy} keyword={keyword} />}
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
