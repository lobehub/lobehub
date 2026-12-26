export const DEFAULT_MARKET_BASE_URL = 'https://market.lobehub.com';

/**
 * Market origin that browsers and users can reach.
 *
 * Use when:
 * - Building a URL that is returned to the client or persisted (download links,
 *   OAuth authorize URLs, asset image URLs)
 * - Calling the Market OIDC endpoints (`/lobehub-oidc/*`) that belong to sign-in
 *
 * Returns:
 * - `MARKET_BASE_URL` verbatim, or the official Market when it is unset or empty
 */
export const getMarketPublicBaseUrl = (): string =>
  process.env.MARKET_BASE_URL || DEFAULT_MARKET_BASE_URL;

/**
 * Market origin for server-to-server API requests.
 *
 * Use when:
 * - The server itself sends the request and the URL never leaves the server
 *
 * Returns:
 * - `MARKET_INTERNAL_URL` without trailing slashes when set, e.g. a private
 *   network address that skips the public CDN and proxies
 * - Otherwise exactly {@link getMarketPublicBaseUrl}
 */
export const getMarketServerBaseUrl = (): string => {
  const internalUrl = process.env.MARKET_INTERNAL_URL?.trim();
  if (internalUrl) return internalUrl.replace(/\/+$/, '');

  return getMarketPublicBaseUrl();
};
