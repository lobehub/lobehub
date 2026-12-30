import { AGENT_CHAT_TOPIC_URL, GROUP_CHAT_TOPIC_URL } from '@lobechat/const';
import { copyToClipboard, type DropdownItem, Icon, toast } from '@lobehub/ui';
import {
  Archive,
  ArchiveRestore,
  CopyPlus,
  Folder,
  FolderInput,
  Forward,
  Hash,
  Link2,
  LucideCopy,
  MessageSquareText,
  PencilLine,
  Pin,
  PinOff,
  Share2,
  Trash,
  Wand2,
} from 'lucide-react';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { isDesktop } from '@/const/version';
import { buildTopicPrompt } from '@/features/AgentSidebar/Topic/List/Item/buildTopicPrompt';
import { createMoveTopicsModal } from '@/features/AgentTopicManager/MoveTopicsModal';
import { useGuestRun } from '@/features/ChannelRunTopics/useGuestRun';
import { createTopicForwardModal } from '@/features/Conversation/MessageForward/TopicForwardModal';
import { confirmRemoveTopic } from '@/features/DeleteTopicConfirm';
import { useFavoriteMenuItem } from '@/features/Favorites';
import { usePrivateAgentLinkNotice } from '@/features/PrivateAgentLinkNotice';
import { useOpenTopicShare } from '@/features/SharePopover/useOpenTopicShare';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useAppOrigin } from '@/hooks/useAppOrigin';
import { usePermission } from '@/hooks/usePermission';
import { isMobileSurface } from '@/utils/mobileSurface';

import type { TopicActions } from './useTopicActions';

export interface TopicMenuParams {
  actions: TopicActions;
  agentId?: string;
  /** Overrides the archive label, e.g. a project calls it "Complete". */
  completionLabel?: string;
  /**
   * Set for a group chat's topic, which has no agent of its own: pinning,
   * sharing, forwarding and moving do not apply to it.
   */
  groupId?: string;
  id?: string;
  isCompleted: boolean;
  isPinned?: boolean;
  /** What only this place offers. Always its own group, right above Delete. */
  placeItems?: () => DropdownItem[];
  /** The open thread, which Share then covers instead of the whole topic. */
  threadId?: string | null;
  title: string;
  workingDirectory?: string;
}

/** Joins the groups that have anything in them with dividers. */
const joinGroups = (groups: DropdownItem[][]): DropdownItem[] =>
  groups
    .filter((group) => group.length > 0)
    .flatMap((group, index) => (index === 0 ? group : [{ type: 'divider' as const }, ...group]));

/**
 * The one menu of a topic, wherever it is listed or open. Everything here shows
 * in every place under the same name and in the same order; a place adds its own
 * items through `placeItems` only.
 */
export const useTopicMenu = ({
  actions,
  agentId,
  completionLabel,
  groupId,
  id,
  isCompleted,
  isPinned,
  placeItems,
  threadId,
  title,
  workingDirectory,
}: TopicMenuParams): (() => DropdownItem[]) => {
  const { t } = useTranslation(['topic', 'common', 'chat']);
  const activeWorkspaceId = useActiveWorkspaceId();
  const activeWorkspaceSlug = useActiveWorkspaceSlug();
  const appOrigin = useAppOrigin();
  const notifyPrivateAgentLink = usePrivateAgentLinkNotice();
  const openTopicShare = useOpenTopicShare();
  const { allowed: canCreate } = usePermission('create_content');
  const { allowed: canEdit } = usePermission('edit_own_content');
  // A guest's Channel run belongs to the guest: nothing may change, share or delete it.
  const isGuestRun = !!useGuestRun(id);

  const path = !id
    ? undefined
    : groupId
      ? GROUP_CHAT_TOPIC_URL(groupId, id)
      : agentId
        ? AGENT_CHAT_TOPIC_URL(agentId, id)
        : undefined;
  // Pin orders the topic list; a favorite adds the topic to the home sidebar's
  // Favorites section. A topic still titled `...` is being named, so it waits
  // for its real title before it can be added.
  const favoriteMenuItem = useFavoriteMenuItem(
    id && path
      ? { path, snapshotReady: !!title && title !== '...', targetId: id, title, type: 'topic' }
      : undefined,
    { showHotkey: false },
  );

  return useCallback(() => {
    const place = placeItems?.() ?? [];
    if (!id) return place;

    const mobile = isMobileSurface();
    const copyItems = [
      {
        icon: <Icon icon={Hash} />,
        key: 'copySessionId',
        label: mobile ? t('actions.copySessionId') : t('actions.copyMenu.topicId'),
        onClick: async () => {
          await copyToClipboard(id);
          toast.success(t('actions.copySessionIdSuccess'));
        },
        sfSymbol: 'number' as const,
      },
      {
        disabled: !path,
        icon: <Icon icon={Link2} />,
        key: 'copyLink',
        label: mobile ? t('actions.copyLink') : t('actions.copyMenu.link'),
        onClick: async () => {
          if (!path) return;
          await copyToClipboard(
            `${appOrigin}${buildWorkspaceAwarePath(path, activeWorkspaceSlug)}`,
          );
          // A private agent's topic link opens for nobody else in the workspace.
          if (groupId || !agentId || !(await notifyPrivateAgentLink(agentId)))
            toast.success(t('actions.copyLinkSuccess'));
        },
        sfSymbol: 'link' as const,
      },
      {
        icon: <Icon icon={MessageSquareText} />,
        key: 'copyTopicPrompt',
        label: mobile ? t('actions.copyTopicPrompt') : t('actions.copyMenu.topicPrompt'),
        onClick: async () => {
          await copyToClipboard(buildTopicPrompt({ id, title, workspaceId: activeWorkspaceId }));
          toast.success(t('actions.copyTopicPromptSuccess'));
        },
        sfSymbol: 'text.bubble' as const,
      },
      ...(isDesktop && workingDirectory
        ? [
            {
              icon: <Icon icon={Folder} />,
              key: 'copyWorkingDirectory',
              label: mobile
                ? t('actions.copyWorkingDirectory')
                : t('actions.copyMenu.workingDirectory'),
              onClick: async () => {
                await copyToClipboard(workingDirectory);
                toast.success(t('actions.copyWorkingDirectorySuccess'));
              },
              sfSymbol: 'folder' as const,
            },
          ]
        : []),
    ];
    // Mobile modals portal root menus into OverlayContainerContext, which submenu
    // portals do not inherit; keeping copy items flat also fits touch interaction.
    const copyGroup = mobile
      ? copyItems
      : [
          {
            children: copyItems,
            icon: <Icon icon={LucideCopy} />,
            key: 'copy',
            label: t('copy', { ns: 'common' }),
            sfSymbol: 'doc.on.doc' as const,
          },
        ];

    if (isGuestRun) return joinGroups([copyGroup as DropdownItem[], place]);

    const groups = [
      [
        {
          disabled: !canEdit,
          icon: <Icon icon={isCompleted ? ArchiveRestore : Archive} />,
          key: 'markCompleted',
          label:
            completionLabel ??
            (isCompleted ? t('actions.unmarkCompleted') : t('actions.markCompleted')),
          onClick: actions.toggleCompleted,
          sfSymbol: isCompleted ? 'tray.and.arrow.up' : 'archivebox',
        },
        !groupId && {
          disabled: !canEdit,
          icon: <Icon icon={isPinned ? PinOff : Pin} />,
          key: 'favorite',
          label: isPinned ? t('actions.unpin') : t('actions.pin'),
          onClick: () => actions.setPinned(!isPinned),
          sfSymbol: isPinned ? 'pin.slash' : 'pin',
        },
        favoriteMenuItem,
      ],
      [
        {
          disabled: !canEdit,
          icon: <Icon icon={Wand2} />,
          key: 'autoRename',
          label: t('actions.autoRename'),
          onClick: actions.autoRename,
          sfSymbol: 'wand.and.stars',
        },
        {
          disabled: !canEdit,
          icon: <Icon icon={PencilLine} />,
          key: 'rename',
          label: t('rename', { ns: 'common' }),
          onClick: actions.rename,
          sfSymbol: 'pencil',
        },
      ],
      [
        !groupId && {
          disabled: !canEdit || !agentId,
          icon: <Icon icon={Share2} />,
          key: 'share',
          label: t('share', { ns: 'common' }),
          onClick: () => {
            if (agentId) openTopicShare({ agentId, threadId, title, topicId: id });
          },
          sfSymbol: 'square.and.arrow.up',
        },
        ...copyGroup,
        {
          disabled: !canCreate,
          icon: <Icon icon={CopyPlus} />,
          key: 'duplicate',
          label: t('actions.duplicate'),
          onClick: actions.duplicate,
          sfSymbol: 'plus.square.on.square',
        },
        !groupId && {
          disabled: !canCreate || !agentId,
          icon: <Icon icon={Forward} />,
          key: 'forwardToAgent',
          label: t('actions.forwardToAgent'),
          onClick: () => {
            if (!agentId) return;
            createTopicForwardModal({ sourceAgentId: agentId, topicId: id, topicTitle: title });
          },
        },
        !groupId && {
          disabled: !canEdit,
          icon: <Icon icon={FolderInput} />,
          key: 'moveToAgent',
          label: t('actions.moveToAgent'),
          onClick: () => {
            createMoveTopicsModal({
              onMoved: actions.onMoved,
              sourceAgentId: agentId,
              topicIds: [id],
            });
          },
        },
      ],
      place,
      [
        {
          danger: true,
          disabled: !canEdit,
          icon: <Icon icon={Trash} />,
          key: 'delete',
          label: t('delete', { ns: 'common' }),
          onClick: () => {
            void confirmRemoveTopic({ onConfirm: actions.remove, topicIds: [id] });
          },
          sfSymbol: 'trash',
        },
      ],
    ];

    return joinGroups(groups.map((group) => group.filter(Boolean) as DropdownItem[]));
  }, [
    actions,
    activeWorkspaceId,
    activeWorkspaceSlug,
    agentId,
    appOrigin,
    canCreate,
    canEdit,
    completionLabel,
    favoriteMenuItem,
    groupId,
    id,
    isCompleted,
    isGuestRun,
    isPinned,
    notifyPrivateAgentLink,
    openTopicShare,
    path,
    placeItems,
    t,
    threadId,
    title,
    workingDirectory,
  ]);
};
