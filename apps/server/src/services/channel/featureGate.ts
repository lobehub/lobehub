import { getServerFeatureFlagsStateFromRuntimeConfig } from '@/server/featureFlags';

/**
 * Whether the Channels sidebar is shown to this user (runtime flag `channel`, off by default).
 * The flag only decides what is surfaced: Channel APIs, pages and Agent history reads
 * (`lobe-channel`, `lh channel`) are open to everyone. The server reads it to skip the direct
 * Channel it would otherwise open for a new Agent, which only shows up in that sidebar.
 */
export const isChannelSidebarEnabled = async (userId?: string) =>
  (await getServerFeatureFlagsStateFromRuntimeConfig(userId)).enableChannels === true;

/**
 * @deprecated Channels no longer depend on the `channel` flag, so this is always true. Kept so
 * existing callers keep compiling until they drop the check.
 */
export const isChannelEnabled = async (_userId?: string) => true;
