import type { WorkingDirEntry } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { getWorkingDirectoryName } from '@/helpers/workingDirectoryPath';
import { localFileService } from '@/services/electron/localFileService';

interface WorkingDirectoryMenuActionsParams {
  close: () => void;
  onClear?: () => void | Promise<void>;
  onPick: (entry: WorkingDirEntry) => void | Promise<void>;
}

/**
 * Row and header actions of the working-directory menu. The selection shows
 * optimistically, so the menu closes at once instead of waiting for the save;
 * a save that fails later is reported in a toast.
 */
export const useWorkingDirectoryMenuActions = ({
  close,
  onClear,
  onPick,
}: WorkingDirectoryMenuActionsParams) => {
  const { t } = useTranslation('device');

  /** Pick a directory the menu already lists. */
  const pickListed = useCallback(
    async (entry: WorkingDirEntry) => {
      close();
      try {
        await onPick(entry);
      } catch {
        toast.error(t('workingDirectory.useFolderFailed'));
      }
    },
    [close, onPick, t],
  );

  const clear = useCallback(async () => {
    close();
    try {
      await onClear?.();
    } catch {
      toast.error(t('workingDirectory.clearFailed'));
    }
  }, [close, onClear, t]);

  /** Open a directory of this machine in its file manager. */
  const openInSystem = useCallback(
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

  return { clear, openInSystem, pickListed };
};
