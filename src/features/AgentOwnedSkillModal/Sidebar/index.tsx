'use client';

import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { NavPanelPortal } from '@/features/NavPanel/NavPanelPortal';
import SideBarHeaderLayout from '@/features/NavPanel/SideBarHeaderLayout';
import SideBarLayout from '@/features/NavPanel/SideBarLayout';

import SkillList from './SkillList';

const Header = memo(() => {
  const { t } = useTranslation('chat');
  return <SideBarHeaderLayout left={t('agentOwnedSkill.sidebar.title')} />;
});

Header.displayName = 'AgentOwnedSkillSidebarHeader';

/** The skill page's own sidebar (`/skills/:id`): every agent's skills, not the home nav. */
const AgentOwnedSkillSidebar = () => (
  <NavPanelPortal navKey="skills">
    <SideBarLayout body={<SkillList />} header={<Header />} />
  </NavPanelPortal>
);

export default AgentOwnedSkillSidebar;
