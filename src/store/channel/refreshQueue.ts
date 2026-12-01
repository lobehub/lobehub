import type { ChannelViewParams } from '@/services/channel';

interface ChannelRefreshers {
  refreshDetail: (params: ChannelViewParams) => Promise<unknown>;
  refreshList: () => Promise<unknown>;
}

/**
 * One change notice reaches every mounted view (sidebar, main conversation, thread panel) in the
 * same tick, and each used to refresh the list on its own: one notify cost three list reads plus
 * the details. Requests made in the same tick are merged into one refresh per view; a resync
 * after a reconnect is merged the same way.
 */
export const createChannelRefreshQueue = (refreshers: () => ChannelRefreshers) => {
  let queuedList = false;
  const queuedDetails = new Map<string, ChannelViewParams>();
  return (detail?: ChannelViewParams) => {
    if (detail) {
      const { before, channelId, threadId } = detail;
      queuedDetails.set(JSON.stringify([channelId, threadId ?? null, before ?? null]), detail);
    }
    if (queuedList) return;
    queuedList = true;
    queueMicrotask(() => {
      const details = [...queuedDetails.values()];
      queuedList = false;
      queuedDetails.clear();
      const { refreshDetail, refreshList } = refreshers();
      void Promise.allSettled([refreshList(), ...details.map((params) => refreshDetail(params))]);
    });
  };
};
