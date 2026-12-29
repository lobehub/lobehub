'use client';

import { createModal, type ModalInstance, useModalContext } from '@lobehub/ui';
import { t } from 'i18next';
import { memo } from 'react';

import { SharePanel } from './index';

interface ShareDialogOptions {
  agentId: string;
  onExport: () => void;
  title: string;
  topicId: string;
}

const ShareDialogContent = memo<ShareDialogOptions>(({ agentId, onExport, title, topicId }) => {
  const { close } = useModalContext();
  return (
    <SharePanel
      agentId={agentId}
      title={title}
      topicId={topicId}
      onClose={close}
      onOpenModal={onExport}
    />
  );
});

ShareDialogContent.displayName = 'ShareDialogContent';

/**
 * The share panel for a menu item. A menu (and more so a right click) leaves no
 * button behind to hang the popover on.
 */
export const openShareDialog = (options: ShareDialogOptions): ModalInstance =>
  createModal({
    content: <ShareDialogContent {...options} />,
    footer: null,
    maskClosable: true,
    styles: { content: { padding: 0 } },
    title: t('share', { ns: 'common' }),
    width: 'min(90vw, 400px)',
  });
