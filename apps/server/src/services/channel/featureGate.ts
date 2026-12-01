import { getServerFeatureFlagsStateFromRuntimeConfig } from '@/server/featureFlags';

/**
 * Whether a new Agent gets its creator's direct Channel (runtime flag `channel`, off by default).
 * That is all the flag decides: Channel APIs, pages and Agent history reads (`lobe-channel`,
 * `lh channel`) are open to everyone, and the sidebar entry is the user's own choice.
 */
export const isAgentDirectChannelEnabled = async (userId?: string) =>
  (await getServerFeatureFlagsStateFromRuntimeConfig(userId)).enableChannels === true;

/**
 * @deprecated Channels no longer depend on the `channel` flag, so this is always true. Kept so
 * existing callers keep compiling until they drop the check.
 */
export const isChannelEnabled = async (_userId?: string) => true;
