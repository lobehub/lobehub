import { useRef, useState } from 'react';

import { lambdaQuery } from '@/libs/trpc/client';
import { ragService } from '@/services/rag';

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
          !query.state.error &&
          typeof query.state.data === 'object' &&
          query.state.data?.status === 'pending'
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
  const retrying = useRef(false);
  const [restarting, setRestarting] = useState(false);
  const [retryError, setRetryError] = useState<unknown>();
  const retry = async () => {
    if (retrying.current) return;
    retrying.current = true;
    setRestarting(true);
    setRetryError(undefined);
    try {
      if (status === 'failed' && !error) await ragService.retryParseFile(fileId);
      const result = await refetch();
      if (!result.error) setFailedUrl(undefined);
    } catch (cause) {
      setRetryError(cause);
    } finally {
      retrying.current = false;
      setRestarting(false);
    }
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
    error: retryError ?? error,
    failed,
    isFetching: isFetching || restarting,
    isLoading,
    pending: status === 'pending' && !error,
    renew,
    resume,
    retry,
    url: typeof data === 'string' && !unsupported ? data : undefined,
  };
};
