import { toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { resolveBusinessFileDownload } from '@/business/client/resolveBusinessFileDownload';
import { fileService } from '@/services/file';
import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';
import { downloadFile } from '@/utils/client/downloadFile';

interface FileWorkActionsParams {
  fileId: string;
  name: string;
  onPreview: () => void;
}

export const useFileWorkActions = ({ fileId, name, onPreview }: FileWorkActionsParams) => {
  const { t } = useTranslation('chat');
  const [downloading, setDownloading] = useState(false);
  const previewing = useChatStore(
    (s) => chatPortalSelectors.showPortal(s) && chatPortalSelectors.previewFileId(s) === fileId,
  );
  const closeFilePreview = useChatStore((s) => s.closeFilePreview);

  const download = async () => {
    setDownloading(true);
    try {
      const file =
        (await resolveBusinessFileDownload({ fileId, name })) ??
        (await fileService.getKnowledgeItem(fileId));
      if (!file?.url) throw new Error(`File ${fileId} has no link.`);
      await downloadFile(file.url, file.name);
    } catch (error) {
      console.error('[work] file download failed:', error);
      toast.error(t('workingPanel.works.file.downloadFailed', { name }));
    } finally {
      setDownloading(false);
    }
  };

  return {
    download,
    downloading,
    previewing,
    togglePreview: previewing ? closeFilePreview : onPreview,
  };
};
