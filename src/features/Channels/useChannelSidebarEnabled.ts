import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useGlobalStore } from '@/store/global';
import { CHANNELS_SECTION_KEY, systemStatusSelectors } from '@/store/global/selectors';

/**
 * Whether the user shows Channels in the sidebar. Channels start hidden and are turned on from the
 * sidebar customizer; the project sidebar follows the same choice. Channel pages and APIs work
 * either way.
 */
export const useChannelSidebarEnabled = () => {
  const activeWorkspaceId = useActiveWorkspaceId();
  return useGlobalStore(
    (s) =>
      !systemStatusSelectors
        .hiddenSidebarSections(activeWorkspaceId)(s)
        .includes(CHANNELS_SECTION_KEY),
  );
};
