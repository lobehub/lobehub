import { useHasWorkspace } from '@/business/client/hooks/useHasWorkspace';
import { useIsWorkspaceLoading } from '@/business/client/hooks/useIsWorkspaceLoading';
import { useServerConfigStore } from '@/store/serverConfig';

import { getSettingsIndexUrl } from '../settingsIndexUrl';
import { useCategory } from './useCategory';

/**
 * Where `/settings` should land, or `undefined` until the server config and
 * the workspace list have loaded. The first tab depends on server flags
 * (billing, provider visibility) and on whether the sidebar is split (only
 * for workspace members); deciding before they arrive — e.g. a cold Electron
 * load, where the config is fetched rather than injected — would commit to a
 * wrong tab.
 */
export const useSettingsIndexUrl = (): string | undefined => {
  const groups = useCategory();
  const serverConfigInit = useServerConfigStore((s) => s.serverConfigInit);
  const hasWorkspace = useHasWorkspace();
  const isWorkspaceLoading = useIsWorkspaceLoading();

  return serverConfigInit && !isWorkspaceLoading
    ? getSettingsIndexUrl(groups, hasWorkspace)
    : undefined;
};
