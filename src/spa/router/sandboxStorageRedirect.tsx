import { Navigate, useLocation } from 'react-router';

import { legacySandboxStoragePath } from './sandboxStoragePath';

/**
 * Redirect legacy `/settings/drive` and `/:workspaceSlug/settings/drive` links
 * to the Docs drive (`…/resource/drive`).
 */
export const LegacySandboxStorageRedirect = () => {
  const { hash, pathname } = useLocation();

  return <Navigate replace to={{ hash, pathname: legacySandboxStoragePath(pathname) }} />;
};
