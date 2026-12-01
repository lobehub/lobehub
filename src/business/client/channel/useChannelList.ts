import type { ChannelListItem } from '@lobechat/types';

import { channelActions, channelSelectors, useChannelStore } from '@/store/channel';

export interface ChannelListState {
  /** `undefined` until the first read settles. */
  channels: ChannelListItem[] | undefined;
  error: unknown;
  refresh: () => Promise<unknown>;
}

/** The caller's channel list, read while `enabled`. */
export const useChannelList = (enabled: boolean): ChannelListState => {
  const { error } = channelActions.useFetchList(enabled);
  const channels = useChannelStore(channelSelectors.list);

  return { channels, error, refresh: channelActions.refreshList };
};
