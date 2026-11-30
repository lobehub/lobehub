import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

/**
 * Whether the Channels sidebar section shows (runtime flag `channel`). It only hides the entry:
 * Channel pages and APIs work either way. Before the per-user flags load the store holds
 * defaults; wait instead of guessing.
 */
export const useChannelSidebarEnabled = () =>
  useServerConfigStore((s) => s.serverConfigInit && serverConfigSelectors.enableChannels(s));
