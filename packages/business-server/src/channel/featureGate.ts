/**
 * Whether collaboration channels are available to this user. The default has none, so it always
 * answers `false`.
 */
export const isChannelEnabled = async (_userId?: string): Promise<boolean> => false;
