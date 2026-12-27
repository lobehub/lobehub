import { type ArtboardBoardView, artboardPagePath } from '@lobechat/types';
import { copyToClipboard, Icon, showContextMenu, toast } from '@lobehub/ui';
import { HashIcon, Link2Icon, MessageSquareTextIcon } from 'lucide-react';
import { type MouseEvent, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useAppOrigin } from '@/hooks/useAppOrigin';

import { useBoard } from '../BoardContext';
import { buildBoardPrompt } from '../data/boardPrompt';
import { artboardActions, useArtboardStore } from '../store';

/** The right-click menu of a board: what to hand an agent so it finds this board. */
export const useBoardContextMenu = () => {
  const { t } = useTranslation('project');
  const model = useBoard();
  const origin = useAppOrigin();
  const workspaceId = useActiveWorkspaceId();
  const workspaceSlug = useActiveWorkspaceSlug();

  return useCallback(
    (event: MouseEvent, board: ArtboardBoardView) => {
      event.preventDefault();
      const { mode, tool } = useArtboardStore.getState();
      // Marks which board the menu is for. Checking and commenting give a selection
      // another meaning, so it stays as it is there.
      if (mode === 'discuss' && tool === 'select') artboardActions.select(board.id);

      const path = artboardPagePath(model.artboard.id, board.id);
      const url = `${origin}${buildWorkspaceAwarePath(path, workspaceSlug)}`;
      const copy = async (text: string, done: string) => {
        await copyToClipboard(text);
        toast.success(done);
      };

      showContextMenu([
        {
          icon: <Icon icon={HashIcon} />,
          key: 'copyId',
          label: t('artboard.menu.copyId'),
          onClick: () => void copy(board.id, t('artboard.menu.idCopied')),
        },
        {
          icon: <Icon icon={Link2Icon} />,
          key: 'copyLink',
          label: t('artboard.menu.copyLink'),
          onClick: () => void copy(url, t('artboard.menu.linkCopied')),
        },
        {
          icon: <Icon icon={MessageSquareTextIcon} />,
          key: 'copyPrompt',
          label: t('artboard.menu.copyPrompt'),
          onClick: () =>
            void copy(
              buildBoardPrompt({ board, model, url, workspaceId }),
              t('artboard.menu.promptCopied'),
            ),
        },
      ]);
    },
    [model, origin, t, workspaceId, workspaceSlug],
  );
};
