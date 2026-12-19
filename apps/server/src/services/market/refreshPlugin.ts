import { MarketAPIError } from '@lobehub/market-sdk';

import { getMarketServerBaseUrl } from './baseUrl';

export interface RefreshPluginResult {
  hasReadme: boolean;
  identifier: string;
  license: string | null;
  licenseStatus?: 'found' | 'not_found';
  readmeStatus?: 'found' | 'not_found';
  repositoryUrl: string;
  stars: number | null;
  status: 'succeeded';
  updated: boolean;
  version: string;
}

/**
 * Refresh README and repository metadata (language, license, stars) for an owned plugin.
 */
export const refreshOwnedPlugin = async (
  identifier: string,
  headers: Record<string, string>,
): Promise<RefreshPluginResult> => {
  const url = new URL(
    `/api/v1/user/plugins/${encodeURIComponent(identifier)}/refresh`,
    getMarketServerBaseUrl(),
  );
  const response = await fetch(url, {
    headers: {
      ...headers,
      Accept: 'application/json',
    },
    method: 'POST',
  });

  const body = await response.json().catch(() => undefined);
  if (!response.ok) {
    throw new MarketAPIError(response.status, response.statusText, body);
  }

  return body;
};
