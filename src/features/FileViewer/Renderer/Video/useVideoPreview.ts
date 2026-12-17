import { useRef, useState } from 'react';

import { lambdaQuery } from '@/libs/trpc/client';

import type { VideoSeek } from '../../videoTimestamp';
import type { VideoResume } from './useVideoSeek';

export const useVideoPreview = (fileId: string, seek?: VideoSeek) => {
  const [failedUrl, setFailedUrl] = useState<string>();
  const [resume, setResume] = useState<VideoResume>();
  const lastRenewal = useRef(0);
  const { data, error, isLoading, isFetching, refetch } =
    lambdaQuery.chunk.getVideoPreview.useQuery(
      { id: fileId, includeStatus: true },
      {
        refetchInterval: (query) =>
          typeof query.state.data === 'object' && query.state.data?.status === 'pending'
            ? 3000
            : false,
        refetchOnWindowFocus: false,
        // Do not swap a valid media source while Chromium is seeking on a second open.
        staleTime: (query) => (typeof query.state.data === 'string' ? 30 * 60 * 1000 : 0),
        retry: false,
      },
    );
  const status = typeof data === 'object' && data?.status;
  const unsupported =
    error?.data?.code === 'NOT_FOUND' && error.message.includes('getVideoPreview');
  const failed =
    !unsupported &&
    (!!error || status === 'failed' || (typeof data === 'string' && failedUrl === data));
  const retry = async () => {
    const result = await refetch();
    if (!result.error) setFailedUrl(undefined);
  };
  const renew = async (player: Pick<HTMLVideoElement, 'currentTime' | 'paused'>) => {
    if (typeof data !== 'string') return;
    // Bound automatic retries for decoder errors that persist across signatures.
    if (Date.now() - lastRenewal.current < 30_000) {
      setFailedUrl(data);
      return;
    }
    lastRenewal.current = Date.now();
    setResume({ paused: player.paused, position: player.currentTime, seek });
    const renewed = await refetch();
    if (renewed.error || renewed.data === data) setFailedUrl(data);
  };
  return {
    error,
    failed,
    isFetching,
    isLoading,
    pending: status === 'pending' && !error,
    renew,
    resume,
    retry,
    url: typeof data === 'string' && !unsupported ? data : undefined,
  };
};
