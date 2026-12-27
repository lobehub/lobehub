import { lambdaQuery } from '@/libs/trpc/client';

/** Retrieval chunks for files owned by the viewer. Requires the app's tRPC provider. */
export const useChunkHighlights = (fileId: string) => {
  const { data } = lambdaQuery.chunk.getChunksByFileId.useInfiniteQuery(
    { id: fileId },
    { getNextPageParam: (lastPage) => lastPage.nextCursor },
  );

  return data?.pages.flatMap((page) => page.items) || [];
};
