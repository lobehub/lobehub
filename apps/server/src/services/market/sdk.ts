import { MarketSDK, type MarketSDKOptions } from '@lobehub/market-sdk';

import { getMarketPublicBaseUrl, getMarketServerBaseUrl } from './baseUrl';

type ServerMarketSDKOptions = Omit<MarketSDKOptions, 'baseURL'>;

/** Origin the SDK built by {@link createMarketSDK} sends its API requests to. */
export const resolveMarketSDKBaseUrl = (options: ServerMarketSDKOptions = {}): string =>
  options.clientId || options.clientSecret ? getMarketPublicBaseUrl() : getMarketServerBaseUrl();

/**
 * Creates the MarketSDK the server uses.
 *
 * API requests go to {@link getMarketServerBaseUrl}. These parts keep the
 * public origin from {@link getMarketPublicBaseUrl}:
 * - `auth`: the Market OIDC endpoints belong to sign-in.
 * - `connect`: Market derives the returned `authorize_url` from the request
 *   origin, and the browser opens that URL.
 * - `marketSkills.getDownloadUrl`, `getAssetImageUrl`, `getAssetInitialUrl`:
 *   the URLs they build are returned to clients, and a skill's download URL is
 *   stored as its source URL.
 * - Client credentials (M2M): the client assertion is signed for
 *   `<baseURL>/oauth/token`, so the whole SDK stays on the public origin.
 *
 * The public parts come from a second SDK built from the same options. Headers
 * set later with `setAuthToken` or `setOwnerAccountId` do not reach them.
 */
export const createMarketSDK = (options: ServerMarketSDKOptions = {}): MarketSDK => {
  const publicBaseURL = getMarketPublicBaseUrl();
  const baseURL = resolveMarketSDKBaseUrl(options);
  const sdk = new MarketSDK({ ...options, baseURL });

  if (baseURL === publicBaseURL) return sdk;

  const publicSdk = new MarketSDK({ ...options, baseURL: publicBaseURL });

  // The SDK types these services as readonly; they are plain instance fields.
  Object.assign(sdk, { auth: publicSdk.auth, connect: publicSdk.connect });
  sdk.marketSkills.getDownloadUrl = publicSdk.marketSkills.getDownloadUrl.bind(
    publicSdk.marketSkills,
  );
  sdk.getAssetImageUrl = publicSdk.getAssetImageUrl.bind(publicSdk);
  sdk.getAssetInitialUrl = publicSdk.getAssetInitialUrl.bind(publicSdk);

  return sdk;
};
