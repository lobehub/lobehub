'use client';

import { HotkeyEnum } from '@lobechat/const/hotkeys';
import { ActionIcon } from '@lobehub/ui';
import { TextSearchIcon } from 'lucide-react';
import { memo, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';

import { useAgentContext } from '@/features/Conversation/useAgentContext';
import {
  isTopicSearchPaneActive,
  subscribeTopicSearchPaneActive,
} from '@/features/Conversation/utils/searchRevealHandoff';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useUserStore } from '@/store/user';
import { settingsSelectors } from '@/store/user/selectors';
import { useHeaderActionSize } from '@/styles/density';

import { isTopicSearchToggleActive, resolveTopicSearchToggleAction } from './toggleAction';

const TopicSearchToggle = memo(() => {
  const { t } = useTranslation('chat');
  const { pathname } = useLocation();
  const { topicId } = useAgentContext();
  const headerActionSmallSize = useHeaderActionSize(true);
  const [showRightPanel, openWorkingSidebar, toggleRightPanel, isStatusInit] = useGlobalStore(
    (s) => [
      systemStatusSelectors.showRightPanel(s),
      s.openWorkingSidebar,
      s.toggleRightPanel,
      systemStatusSelectors.isStatusInit(s),
    ],
  );
  const topicSearchPaneActive = useSyncExternalStore(
    subscribeTopicSearchPaneActive,
    () => isTopicSearchPaneActive(topicId ?? undefined),
    () => false,
  );
  const hotkey = useUserStore(settingsSelectors.getHotkeyById(HotkeyEnum.FindInTopic));

  if (!topicId || pathname.startsWith('/popup') || !isStatusInit) return null;

  const toggleState = {
    paneActive: topicSearchPaneActive,
    showRightPanel: Boolean(showRightPanel),
  };
  const active = isTopicSearchToggleActive(toggleState);

  return (
    <ActionIcon
      active={active}
      aria-label={t('workingPanel.search.findInTopic')}
      icon={TextSearchIcon}
      size={headerActionSmallSize}
      title={t('workingPanel.search.findInTopic')}
      tooltipProps={{ hotkey, placement: 'bottom' }}
      onClick={() => {
        if (resolveTopicSearchToggleAction(toggleState) === 'close') {
          toggleRightPanel(false);
          return;
        }
        openWorkingSidebar('search');
      }}
    />
  );
});

TopicSearchToggle.displayName = 'TopicSearchToggle';

export default TopicSearchToggle;
