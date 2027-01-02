import { confirmModal, toast } from '@lobehub/ui';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import VisibilityConfirmContent from '@/features/VisibilityConfirmContent';
import { useKnowledgeBaseStore } from '@/store/library';

/**
 * The guarded library actions the row menu and the settings page share: each
 * opens its confirmation and reports the outcome. Callers decide who may see them.
 */
export const useLibraryActions = (id: string) => {
  const { t } = useTranslation(['file', 'common', 'chat']);
  const removeKnowledgeBase = useKnowledgeBaseStore((s) => s.removeKnowledgeBase);
  const publishKnowledgeBaseToWorkspace = useKnowledgeBaseStore(
    (s) => s.publishKnowledgeBaseToWorkspace,
  );
  const setKnowledgeBaseVisibility = useKnowledgeBaseStore((s) => s.setKnowledgeBaseVisibility);

  const confirmDelete = useCallback(() => {
    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: t('library.list.confirmRemoveLibrary'),
      okButtonProps: { danger: true },
      okText: t('delete', { ns: 'common' }),
      // Not awaited: deleting the files can take a while. The dialog closes, the
      // library leaves every list, and its own pages return to the library index.
      onOk: () => {
        removeKnowledgeBase(id).catch((error) => {
          console.error(error);
          toast.error(t('library.list.removeFailed'));
        });
      },
      title: t('header.actions.deleteLibrary'),
    });
  }, [id, removeKnowledgeBase, t]);

  const confirmPublish = useCallback(() => {
    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: <VisibilityConfirmContent variant="publish" />,
      okText: t('continue', { ns: 'common' }),
      onOk: async () => {
        try {
          await publishKnowledgeBaseToWorkspace(id);
          toast.success(t('resources.publishToWorkspace.success', { ns: 'chat' }));
        } catch (error) {
          console.error(error);
          toast.error(t('resources.publishToWorkspace.error', { ns: 'chat' }));
        }
      },
      title: t('library.publishConfirm.title'),
    });
  }, [id, publishKnowledgeBaseToWorkspace, t]);

  const confirmMakePrivate = useCallback(() => {
    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: <VisibilityConfirmContent variant="makePrivate" />,
      okButtonProps: { danger: true },
      okText: t('continue', { ns: 'common' }),
      onOk: async () => {
        try {
          await setKnowledgeBaseVisibility(id, 'private');
          toast.success(t('makePrivate.success', { ns: 'common' }));
        } catch (error) {
          console.error(error);
          toast.error(t('makePrivate.error', { ns: 'common' }));
        }
      },
      title: t('makePrivate.confirm.title', { ns: 'common' }),
    });
  }, [id, setKnowledgeBaseVisibility, t]);

  return { confirmDelete, confirmMakePrivate, confirmPublish };
};
