import { useEffect } from 'react';

import { useResourceManagerStore } from '@/features/ResourceManager/store';
import { resourceService } from '@/services/resource';
import { getChunkTargetId, useFileStore } from '@/store/file';
import { AsyncTaskStatus } from '@/types/asyncTask';
import { type FileListItem } from '@/types/files';
import { isPageVisible } from '@/utils/client/pageVisibility';

export const useCheckTaskStatus = (data: FileListItem[] | undefined, searchKey?: string) => {
  const processingFileIds =
    data
      ?.filter(
        (item) =>
          item.sourceType === 'file' &&
          (item.chunkingStatus === AsyncTaskStatus.Pending ||
            item.chunkingStatus === AsyncTaskStatus.Processing ||
            item.embeddingStatus === AsyncTaskStatus.Pending ||
            item.embeddingStatus === AsyncTaskStatus.Processing),
      )
      .map(getChunkTargetId) ?? [];
  const processingKey = processingFileIds.join(',');

  // Poll every 5s to check if chunking/embedding status has changed
  useEffect(() => {
    if (processingFileIds.length === 0) return;

    let active = true;
    const interval = setInterval(() => {
      if (!isPageVisible()) return;
      void resourceService
        .getResourceStatusesByIds(processingFileIds)
        .then((items) => {
          if (!active) return;
          if (searchKey) useResourceManagerStore.getState().patchSearchStatuses(searchKey, items);
          useFileStore.getState().patchLocalResourceStatuses(items);
        })
        .catch((error) => {
          console.error('Failed to sync knowledge item statuses:', error);
        });
    }, 5000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [processingKey, searchKey]);
};
