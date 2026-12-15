import type { ChannelListItem } from '@lobechat/types';

export interface ChannelListState {
  /** `undefined` until the first read settles. */
  channels: ChannelListItem[] | undefined;
  error: unknown;
  refresh: () => Promise<unknown>;
}

const EMPTY: ChannelListItem[] = [];
const STATE: ChannelListState = { channels: EMPTY, error: undefined, refresh: async () => {} };

/** The caller's channel list, read while `enabled`. The default has none. */
export const useChannelList = (_enabled: boolean): ChannelListState => STATE;
