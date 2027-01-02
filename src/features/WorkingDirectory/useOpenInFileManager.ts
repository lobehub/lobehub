import { toast } from '@lobehub/ui';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { getWorkingDirectoryName } from '@/helpers/workingDirectoryPath';
import { localFileService } from '@/services/electron/localFileService';
import { isMacOS } from '@/utils/platform';

/**
 * Open a folder of this machine in its file manager — Finder on a Mac. Desktop
 * app only, and only for this machine's own folders: offer it nowhere else.
 */
export const useOpenInFileManager = () => {
  const { t } = useTranslation('device');

  const open = useCallback(
    async (path: string) => {
      try {
        const result = await localFileService.openLocalFolder({ isDirectory: true, path });
        if (!result.success) throw new Error(result.error);
      } catch {
        toast.error(
          t('workingDirectory.openInSystemFailed', {
            name: getWorkingDirectoryName(path) ?? path,
          }),
        );
      }
    },
    [t],
  );

  return {
    label: t(isMacOS() ? 'workingDirectory.openInFinder' : 'workingDirectory.openInFileManager'),
    open,
  };
};
