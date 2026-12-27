import type { ConnectorOIDCConfig } from '@lobechat/types';

import type { DecryptedConnector } from '@/database/models/connector';

/**
 * The OAuth client a connector keeps when it is added again, `undefined` when
 * the add moves it to another server, client or kind of credential: tokens
 * belong to the server and client that issued them.
 */
export const resolveReAddedOAuthClient = (
  existing: Pick<DecryptedConnector, 'mcpServerUrl' | 'oidcConfig'>,
  next: {
    credentials: string | null;
    mcpServerUrl: string | null;
    oidcConfig: ConnectorOIDCConfig | null;
  },
): ConnectorOIDCConfig | undefined => {
  const { oidcConfig: stored } = existing;
  const { oidcConfig: added } = next;
  if (!stored || !added || next.credentials || existing.mcpServerUrl !== next.mcpServerUrl) return;
  const sameClient = added.clientId
    ? added.clientId === stored.clientId
    : added.scheme !== 'pre_registration' && stored.scheme !== 'pre_registration';
  if (!sameClient) return;
  return {
    ...stored,
    // What the add leaves out (a manifest without a scope) keeps its stored value
    ...Object.fromEntries(
      Object.entries(added).filter(
        ([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0),
      ),
    ),
    scheme: stored.scheme,
  };
};
