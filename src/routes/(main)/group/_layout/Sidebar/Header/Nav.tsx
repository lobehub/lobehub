'use client';

import { Flexbox } from '@lobehub/ui';
import { BotPromptIcon } from '@lobehub/ui/icons';
import { MessageSquarePlusIcon, SearchIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import urlJoin from 'url-join';

import { useGroupPanelStore } from '@/features/GroupFlow/store';
import NavItem from '@/features/NavPanel/components/NavItem';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { useActiveRouteParams } from '@/hooks/useActiveRouteParams';
import { useQueryRoute } from '@/hooks/useQueryRoute';
import { useAgentGroupStore } from '@/store/agentGroup';
import { useGlobalStore } from '@/store/global';

const Nav = memo(() => {
  const { t } = useTranslation('chat');
  const { t: tTopic } = useTranslation('topic');
  const openTab = useGroupPanelStore((s) => s.openTab);
  const isProfileOpen = useGroupPanelStore((s) => s.open && s.tab === 'profile');
  const params = useActiveRouteParams();
  const groupId = params.gid;
  const { pathname } = useActiveLocation();
  const isProfileActive = pathname.includes('/profile');
  const router = useQueryRoute();
  const toggleCommandMenu = useGlobalStore((s) => s.toggleCommandMenu);
  const switchToNewTopic = useAgentGroupStore((s) => s.switchToNewTopic);

  return (
    <Flexbox gap={1} paddingInline={4}>
      <NavItem
        icon={MessageSquarePlusIcon}
        title={tTopic('actions.addNewTopic')}
        onClick={switchToNewTopic}
      />
      <NavItem
        active={isProfileOpen || isProfileActive}
        icon={BotPromptIcon}
        title={t('tab.groupProfile')}
        onClick={() => {
          if (isProfileActive) router.push(urlJoin('/group', groupId!));
          openTab('profile');
        }}
      />
      <NavItem
        icon={SearchIcon}
        title={t('tab.search')}
        onClick={() => {
          toggleCommandMenu(true);
        }}
      />
    </Flexbox>
  );
});

export default Nav;
