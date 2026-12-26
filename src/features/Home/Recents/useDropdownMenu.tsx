import type { RecentItem } from '@lobechat/types';
import { type DropdownItem } from '@lobehub/ui';
import { confirmModal, Icon } from '@lobehub/ui';
import { PencilLineIcon, Trash } from 'lucide-react';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useDocumentTransferMenuItem } from '@/business/client/hooks/useDocumentTransferMenuItem';
import { openRenameModal } from '@/components/RenameModal';
import { confirmRemoveTopic } from '@/features/DeleteTopicConfirm';
import { usePermission } from '@/hooks/usePermission';
import type { NativeContextMenuItem } from '@/libs/contextMenu/types';
import { documentService } from '@/services/document';
import { topicService } from '@/services/topic';
import { useHomeStore } from '@/store/home';

export const useRecentItemDropdownMenu = (item: RecentItem) => {
  const { t } = useTranslation(['common', 'topic', 'components']);
  const [renameRecent, refreshRecents] = useHomeStore((s) => [s.renameRecent, s.refreshRecents]);

  // Viewer can read recents but cannot rename/delete them — keep the menu
  // items visible-but-disabled so the affordance is clear (per disabled-not-
  // hidden UX rule).
  const { allowed: canEdit } = usePermission('edit_own_content');

  const transferMenuItems = useDocumentTransferMenuItem(
    item.type === 'document' ? item.id : undefined,
  );

  const handleRename = useCallback(
    (newTitle: string) => renameRecent({ id: item.id, title: newTitle, type: item.type }),
    [item.id, item.type, renameRecent],
  );

  const handleDelete = useCallback(() => {
    if (item.type === 'topic') {
      void confirmRemoveTopic({
        onConfirm: async (removeFiles) => {
          // Home has no active agent/group, so chatStore.removeTopic early-returns; call the service directly.
          await topicService.removeTopic(item.id, removeFiles);
          await refreshRecents();
        },
        topicIds: [item.id],
      });
      return;
    }

    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: t('FileManager.actions.confirmDelete', { ns: 'components' }),
      okButtonProps: { danger: true },
      okText: t('delete', { ns: 'common' }),
      onOk: async () => {
        await documentService.deleteDocument(item.id);
        await refreshRecents();
      },
      title: t('delete', { ns: 'common' }),
    });
  }, [item, refreshRecents, t]);

  const dropdownMenu = useCallback((): DropdownItem[] => {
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

  return { dropdownMenu };
};
