import { AsyncTaskStatus } from '@lobechat/types';

import { useClientDataSWR } from '@/libs/swr';
import { userMemoryKeys } from '@/libs/swr/keys';
import { type MemoryExtractionTask } from '@/services/userMemory/extraction';
import { memoryExtractionService } from '@/services/userMemory/extraction';

export const useMemoryAnalysisAsyncTask = (taskId?: string) => {
  const swr = useClientDataSWR<MemoryExtractionTask | null>(
    taskId ? userMemoryKeys.analysisTask(taskId) : userMemoryKeys.analysisTask(),
    () => memoryExtractionService.getTask(taskId),
    {
      refreshInterval: (data) =>
        data && [AsyncTaskStatus.Pending, AsyncTaskStatus.Processing].includes(data.status)
          ? 5000
          : 0,
    },
  );

  return {
    ...swr,
    refresh: swr.mutate,
  };
};
