import { GROUP_CHAT_TOPIC_URL, TOPIC_URL } from '@lobechat/const';
import { getWorkingDirEffectivePath, type RecentItem } from '@lobechat/types';
import { confirmModal, type DropdownItem, Icon } from '@lobehub/ui';
import { PencilLineIcon, Trash } from 'lucide-react';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useDocumentTransferMenuItem } from '@/business/client/hooks/useDocumentTransferMenuItem';
import { openRenameModal } from '@/components/RenameModal';
import { useTopicActions, useTopicMenu, useTopicOpenItems } from '@/features/TopicMenu';
import { usePermission } from '@/hooks/usePermission';
import type { NativeContextMenuItem } from '@/libs/contextMenu/types';
import { documentService } from '@/services/document';
import { useHomeStore } from '@/store/home';

/** The group a group chat's topic belongs to; its row carries no agent. */
const getGroupId = (item: RecentItem) => item.routePath.match(/^\/group\/([^/]+)/)?.[1];

/** The shared topic menu for a conversation in Recent. */
export const useRecentTopicMenu = (item: RecentItem): (() => DropdownItem[]) => {
  const { id, title } = item;
  const agentId = item.agentId ?? undefined;
  const groupId = getGroupId(item);

  const getCopyPath = useCallback(
    (topicId: string) => (groupId ? GROUP_CHAT_TOPIC_URL(groupId, topicId) : TOPIC_URL(topicId)),
    [groupId],
  );
  // Recent leaves archived conversations out, so a row is never completed.
  const actions = useTopicActions({ agentId, getCopyPath, id, isCompleted: false, title });
  const { newTab, newWindow } = useTopicOpenItems({ agentId, groupId, id });
  const placeItems = useCallback(() => [...newTab, ...newWindow], [newTab, newWindow]);

  return useTopicMenu({
    actions,
    agentId,
    groupId,
    id,
    isCompleted: false,
    isPinned: !!item.favorite,
    placeItems,
    title,
    workingDirectory: getWorkingDirEffectivePath(
      item.metadata?.workingDirectoryConfig ?? item.metadata?.workingDirectory,
    ),
  });
};

/** Rename, transfer and delete for a page in Recent. */
export const useRecentDocumentMenu = (item: RecentItem): (() => DropdownItem[]) => {
  const { t } = useTranslation(['common', 'components']);
  const [renameRecent, refreshRecents, revalidateRecentTarget] = useHomeStore((s) => [
    s.renameRecent,
    s.refreshRecents,
    s.revalidateRecentTarget,
  ]);

  // Viewer can read recents but cannot rename/delete them — keep the menu
  // items visible-but-disabled so the affordance is clear (per disabled-not-
  // hidden UX rule).
  const { allowed: canEdit } = usePermission('edit_own_content');

  const transferMenuItems = useDocumentTransferMenuItem(item.id);

  const handleRename = useCallback(
    (newTitle: string) => renameRecent({ id: item.id, title: newTitle, type: item.type }),
    [item.id, item.type, renameRecent],
  );

  const handleDelete = useCallback(() => {
    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: t('FileManager.actions.confirmDelete', { ns: 'components' }),
      okButtonProps: { danger: true },
      okText: t('delete', { ns: 'common' }),
      onOk: async () => {
        await documentService.deleteDocument(item.id);
        await Promise.all([refreshRecents(), revalidateRecentTarget('document')]);
      },
      title: t('delete', { ns: 'common' }),
    });
  }, [item.id, refreshRecents, revalidateRecentTarget, t]);

  return useCallback((): DropdownItem[] => {
    const items: NativeContextMenuItem[] = [
      {
        disabled: !canEdit,
        icon: <Icon icon={PencilLineIcon} />,
        key: 'rename',
        label: t('rename'),
        onClick: () => openRenameModal({ defaultValue: item.title, onSave: handleRename }),
        sfSymbol: 'pencil',
      },
      ...(transferMenuItems ?? []),
      ...(transferMenuItems?.length ? [{ type: 'divider' as const }] : []),
      {
        danger: true,
        disabled: !canEdit,
        icon: <Icon icon={Trash} />,
        key: 'delete',
        label: t('delete'),
        onClick: handleDelete,
        sfSymbol: 'trash',
      },
    ];
    return items as DropdownItem[];
  }, [canEdit, t, item.title, handleRename, handleDelete, transferMenuItems]);
};
