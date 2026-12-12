'use client';

import { Flexbox } from '@lobehub/ui';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { NavPanelPortal } from '@/features/NavPanel/NavPanelPortal';
import SideBarHeaderLayout from '@/features/NavPanel/SideBarHeaderLayout';
import SideBarLayout from '@/features/NavPanel/SideBarLayout';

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

  // An agent that no longer owns a skill drops out of the filter instead of emptying the list.
  const agentId = owners.some((owner) => owner.agentId === selectedAgentId)
    ? selectedAgentId
    : undefined;

  return (
    <NavPanelPortal navKey="skills">
      <SideBarLayout
        body={<SkillList agentId={agentId} keyword={keyword} />}
        header={
          <Flexbox>
            <Header />
            <FilterBar
              agentId={agentId}
              keyword={keyword}
              owners={owners}
              onAgentChange={setSelectedAgentId}
              onKeywordChange={setKeyword}
            />
          </Flexbox>
        }
      />
    </NavPanelPortal>
  );
};

export default AgentOwnedSkillSidebar;
