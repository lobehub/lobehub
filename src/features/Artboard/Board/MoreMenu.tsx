import { ActionIcon, type ActionIconProps, confirmModal, DropdownMenu, toast } from '@lobehub/ui';
import { MoreHorizontalIcon, Trash2Icon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { artboardService } from '@/services/artboard';
import { workService } from '@/services/work';
import { workActions } from '@/store/work';

import { useBoard } from '../BoardContext';
import { deleteArtboard, type DeleteArtboardOutcome } from '../data/deleteArtboard';
import { mutateArtboard } from '../data/useArtboard';
import type { BoardLeave } from './States';

const NOTICE: Record<DeleteArtboardOutcome, 'error' | 'success'> = {
  done: 'success',
  failed: 'error',
  forbidden: 'error',
  gone: 'success',
};

interface MoreMenuProps {
  /** Where the reader goes once the board is deleted; without one, the view shows it is gone. */
  leave?: BoardLeave;
  size: ActionIconProps['size'];
}

const MoreMenu = ({ leave, size }: MoreMenuProps) => {
  const { t } = useTranslation('project');
  const { id } = useBoard().artboard;

  const confirmDelete = () =>
    confirmModal({
      content: t('artboard.delete.confirm'),
      okButtonProps: { danger: true },
      okText: t('artboard.delete.action'),
      onOk: () =>
        deleteArtboard(id, {
          forgetWorks: async (workIds) => {
            for (const workId of workIds) workActions.removeWork(workId);
            // The card may also sit in the conversation that made the board.
            await workService.refreshAllConversations();
          },
          leave: leave?.onLeave ?? (() => void mutateArtboard(id)),
          notify: (outcome) => toast[NOTICE[outcome]](t(`artboard.delete.${outcome}`)),
          remove: artboardService.delete,
        }),
      title: t('artboard.delete.confirmTitle'),
    });

  return (
    <DropdownMenu
      placement="bottomRight"
      items={[
        {
          danger: true,
          icon: Trash2Icon,
          key: 'delete',
          label: t('artboard.delete.action'),
          onClick: confirmDelete,
        },
      ]}
    >
      <ActionIcon icon={MoreHorizontalIcon} size={size} title={t('artboard.header.more')} />
    </DropdownMenu>
  );
};

export default MoreMenu;
