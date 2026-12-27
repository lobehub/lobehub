import { toast } from '@lobehub/ui';
import { t } from 'i18next';

import { fileService } from '@/services/file';

import { forgetAttachments } from './store';

/**
 * 存到云盘: the file becomes library material and lists in the Drive. Only
 * the uploader's own files move; resolves whether this one did.
 */
export const saveAttachmentToDrive = async (fileId: string): Promise<boolean> => {
  try {
    const moved = await fileService.moveFilesToLibrary([fileId]);
    if (moved.length === 0) {
      toast.error(t('attachments.saveFailed', { ns: 'file' }));
      return false;
    }
    toast.success(t('attachments.saved', { ns: 'file' }));
    await forgetAttachments(moved);
    return true;
  } catch (error) {
    console.error('Failed to save the attachment to the Drive:', error);
    toast.error(t('attachments.saveFailed', { ns: 'file' }));
    return false;
  }
};

/** Deletes an attachment the caller already confirmed (see `confirmDeleteFile`). */
export const deleteAttachment = async (fileId: string) => {
  try {
    await fileService.removeFile(fileId);
    await forgetAttachments([fileId]);
  } catch (error) {
    console.error('Failed to delete the attachment:', error);
    toast.error(t('operationFailed', { ns: 'common' }));
  }
};
