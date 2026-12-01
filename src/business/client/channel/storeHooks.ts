import { channelActions } from '@/store/channel';
import { refreshChannelListIfEnabled } from '@/store/channel/refreshIfEnabled';

/** Re-reads the channel list after a write that may have opened a channel. */
export { refreshChannelListIfEnabled };

/** Lets restored threads show again after the store hid them as removed. */
export const forgetThreadRemovals = (threadIds: string[]): void =>
  channelActions.forgetThreadRemovals(threadIds);

/** Drops the signed-in user's channel data, e.g. on sign-out or a data-context switch. */
export const resetChannelUserData = (): void => channelActions.reset();
