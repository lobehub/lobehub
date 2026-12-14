/** Re-reads the channel list after a write that may have opened a channel. The default does nothing. */
export const refreshChannelListIfEnabled = (): void => {};

/** Lets restored threads show again after the store hid them as removed. The default does nothing. */
export const forgetThreadRemovals = (_threadIds: string[]): void => {};

/** Drops the signed-in user's channel data. The default does nothing. */
export const resetChannelUserData = (): void => {};
