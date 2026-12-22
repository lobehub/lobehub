import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';
import { useGlobalStore } from '@/store/global';
import { CHANNELS_SECTION_KEY, systemStatusSelectors } from '@/store/global/selectors';

/**
 * Whether Channels are enabled in the outer sidebar: the Channels feature is
 * enabled and the user has not left the Channels section hidden in the sidebar
 * customizer (where it starts hidden by default).
 */
export const useChannelSidebarEnabled = () => {
  const channelsEnabled = useChannelsEnabled();
  const activeWorkspaceId = useActiveWorkspaceId();
  const sectionVisible = useGlobalStore(
    (s) =>
      !systemStatusSelectors
        .hiddenSidebarSections(activeWorkspaceId)(s)
        .includes(CHANNELS_SECTION_KEY),
  );

  return channelsEnabled && sectionVisible;
};
