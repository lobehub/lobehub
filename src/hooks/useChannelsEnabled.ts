import { channelsAvailable } from '@/business/client/channel/capability';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

/**
 * Whether channels show for the current user: the build ships them and the user's flag is on.
 * Before the per-user flags load the store holds defaults; wait instead of guessing.
 */
export const useChannelsEnabled = () =>
  useServerConfigStore(
    (s) => channelsAvailable && s.serverConfigInit && serverConfigSelectors.enableChannels(s),
  );
