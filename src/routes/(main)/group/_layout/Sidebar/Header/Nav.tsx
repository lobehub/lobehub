'use client';

import { Flexbox } from '@lobehub/ui';
import { BotPromptIcon } from '@lobehub/ui/icons';
import { MessageSquarePlusIcon, SearchIcon, SlidersHorizontalIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import urlJoin from 'url-join';

import { useGroupPanelStore } from '@/features/GroupFlow/store';
import NavItem from '@/features/NavPanel/components/NavItem';
import { useResourceAccess } from '@/features/ResourcePermission/useResourceAccess';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { useActiveRouteParams } from '@/hooks/useActiveRouteParams';
import { usePermission } from '@/hooks/usePermission';
import { useQueryRoute } from '@/hooks/useQueryRoute';
import { useAgentGroupStore } from '@/store/agentGroup';
import { useChatStore } from '@/store/chat';
import { useGlobalStore } from '@/store/global';
import { featureFlagsSelectors, useServerConfigStore } from '@/store/serverConfig';

const Nav = memo(() => {
  const { t } = useTranslation('chat');
  const { t: tTopic } = useTranslation('topic');
  const { t: tGroup } = useTranslation('agentGroup');
  const openSettings = useGroupPanelStore((s) => s.openSettings);
  const isSettingsOpen = useGroupPanelStore((s) => s.open && s.view.type === 'settings');
  const params = useActiveRouteParams();
  const groupId = params.gid;
  const { pathname } = useActiveLocation();
  const isProfileActive = pathname.includes('/profile');
  const router = useQueryRoute();
  const { isAgentEditable } = useServerConfigStore(featureFlagsSelectors);
  const { allowed: canEditContent } = usePermission('edit_own_content');
  const { canEditResource, isAccessResolved } = useResourceAccess('agentGroup', groupId);
  const toggleCommandMenu = useGlobalStore((s) => s.toggleCommandMenu);
  const switchTopic = useChatStore((s) => s.switchTopic);
  const switchToNewTopic = useAgentGroupStore((s) => s.switchToNewTopic);

  return (
    <Flexbox gap={1} paddingInline={4}>
      <NavItem
        icon={MessageSquarePlusIcon}
        title={tTopic('actions.addNewTopic')}
        onClick={switchToNewTopic}
      />
      <NavItem
        active={isSettingsOpen && !isProfileActive}
        icon={SlidersHorizontalIcon}
        title={tGroup('settings.title')}
        onClick={() => {
          if (isProfileActive) router.push(urlJoin('/group', groupId!));
          openSettings();
        }}
      />
      {isAgentEditable && isAccessResolved && canEditContent && canEditResource && (
        <NavItem
          active={isProfileActive}
          icon={BotPromptIcon}
          title={t('tab.groupProfile')}
          onClick={() => {
            switchTopic(null, { skipRefreshMessage: true });
            router.push(urlJoin('/group', groupId!, 'profile'));
          }}
        />
      )}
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
