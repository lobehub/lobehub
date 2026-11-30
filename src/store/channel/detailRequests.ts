import type { ChannelDetail } from '@lobechat/types';

import { channelService, type ChannelViewParams } from '@/services/channel';

/** A Channel view request dropped because the user left that Channel; never an error to show. */
export class ChannelDetailAbortedError extends Error {
  override name = 'AbortError';
  /** Read by the SWR retry gate: a request nobody waits for is not retried. */
  readonly meta = { shouldRetry: false };
}

export const isChannelDetailAborted = (error: unknown) =>
  error instanceof ChannelDetailAbortedError;

/** Detail requests in flight, with the Channel each reads. */
const inflight = new Map<AbortController, string>();

/** The detail fetcher: each request can be aborted with the Channel it reads. */
export const fetchChannelDetail = async (params: ChannelViewParams): Promise<ChannelDetail> => {
  const controller = new AbortController();
  inflight.set(controller, params.channelId);
  try {
    return await channelService.detail(params, controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
    throw new ChannelDetailAbortedError();
  } finally {
    inflight.delete(controller);
  }
};

/**
 * Abort every view request still in flight for a Channel the user just left (its main
 * conversation, threads and older pages). A kept conversation shows its cached view meanwhile.
 */
export const abortChannelDetailRequests = (channelId: string) => {
  for (const [controller, id] of inflight) if (id === channelId) controller.abort();
};
