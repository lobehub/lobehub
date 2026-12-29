import { AGENT_CHAT_TOPIC_URL, GROUP_CHAT_TOPIC_URL } from '@lobechat/const';
import { type DropdownItem, Icon } from '@lobehub/ui';
import { ExternalLink, PanelRight, PanelTop } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { isDesktop } from '@/const/version';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useChatStore } from '@/store/chat';
import { useElectronStore } from '@/store/electron';
import { useGlobalStore } from '@/store/global';

interface TopicOpenItemsParams {
  agentId?: string;
  groupId?: string;
  id?: string;
}

/**
 * The ways to open a topic somewhere else. Each is a list so that a place can
 * spread the ones it offers: a tab and a window exist only in the desktop app.
 */
export const useTopicOpenItems = ({ agentId, groupId, id }: TopicOpenItemsParams) => {
  const { t } = useTranslation(['topic', 'common']);
  const navigate = useWorkspaceAwareNavigate();
  const activeWorkspaceSlug = useActiveWorkspaceSlug();
  const addTab = useElectronStore((s) => s.addTab);
  const [openTopicInNewWindow, openGroupTopicInNewWindow] = useGlobalStore((s) => [
    s.openTopicInNewWindow,
    s.openGroupTopicInNewWindow,
  ]);
  const openTopicInPortal = useChatStore((s) => s.openTopicInPortal);

  return useMemo(() => {
    const none: DropdownItem[] = [];
    if (!id || !(agentId || groupId)) return { newTab: none, newWindow: none, onRight: none };

    const newTab: DropdownItem[] = [
      {
        icon: <Icon icon={PanelTop} />,
        key: 'openInNewTab',
        label: t('actions.openInNewTab'),
        onClick: () => {
          const url = buildWorkspaceAwarePath(
            groupId ? GROUP_CHAT_TOPIC_URL(groupId, id) : AGENT_CHAT_TOPIC_URL(agentId!, id),
            activeWorkspaceSlug,
          );
          addTab(url);
          navigate(url, { escape: true });
        },
      },
    ];
    const newWindow: DropdownItem[] = [
      {
        icon: <Icon icon={ExternalLink} />,
        key: 'openInNewWindow',
        label: t('actions.openInNewWindow'),
        onClick: () => {
          if (groupId) openGroupTopicInNewWindow(groupId, id);
          else openTopicInNewWindow(agentId!, id);
        },
      },
    ];
    const onRight: DropdownItem[] = [
      {
        icon: <Icon icon={PanelRight} />,
        key: 'openOnRight',
        label: t('openOnRight', { ns: 'common' }),
        onClick: () => openTopicInPortal(id),
      },
    ];

    return {
      newTab: isDesktop ? newTab : none,
      newWindow: isDesktop ? newWindow : none,
      onRight,
    };
  }, [
    activeWorkspaceSlug,
    addTab,
    agentId,
    groupId,
    id,
    navigate,
    openGroupTopicInNewWindow,
    openTopicInNewWindow,
    openTopicInPortal,
    t,
  ]);
};
