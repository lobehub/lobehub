'use client';

import { HotkeyEnum } from '@lobechat/const/hotkeys';
import { ActionIcon } from '@lobehub/ui';
import { SearchIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';

import { useAgentContext } from '@/features/Conversation/useAgentContext';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useUserStore } from '@/store/user';
import { settingsSelectors } from '@/store/user/selectors';
import { useHeaderActionSize } from '@/styles/density';

const TopicSearchToggle = memo(() => {
  const { t } = useTranslation('chat');
  const { pathname } = useLocation();
  const { topicId } = useAgentContext();
  const headerActionSmallSize = useHeaderActionSize(true);
  const [showRightPanel, workingSidebarTab, openWorkingSidebar, isStatusInit] = useGlobalStore(
    (s) => [
      systemStatusSelectors.showRightPanel(s),
      s.status.workingSidebarTab,
      s.openWorkingSidebar,
      systemStatusSelectors.isStatusInit(s),
    ],
  );
  const hotkey = useUserStore(settingsSelectors.getHotkeyById(HotkeyEnum.FindInTopic));

  if (!topicId || pathname.startsWith('/popup') || !isStatusInit) return null;

  return (
    <ActionIcon
      active={showRightPanel && workingSidebarTab === 'search'}
      aria-label={t('workingPanel.search.findInTopic')}
      icon={SearchIcon}
      size={headerActionSmallSize}
      title={t('workingPanel.search.findInTopic')}
      tooltipProps={{ hotkey, placement: 'bottom' }}
      onClick={() => openWorkingSidebar('search')}
    />
  );
});

TopicSearchToggle.displayName = 'TopicSearchToggle';

export default TopicSearchToggle;
