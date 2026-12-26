import { MarketAPIError } from '@lobehub/market-sdk';
import debug from 'debug';

import { generateTrustedClientToken, type TrustedClientUserInfo } from '@/libs/trusted-client';
import {
  findTrustedClientUnavailable,
  TrustedClientUnavailableError,
} from '@/libs/trusted-client/errors';

import { getMarketPublicBaseUrl } from './baseUrl';

const log = debug('lobe-server:market-identity');

/** Who a request to the Market is from. The trusted client token wins over the access token. */
export interface MarketIdentity {
  /** The user's own Market access token, from the Market sign-in. */
  accessToken?: string;
  userInfo?: TrustedClientUserInfo;
}

interface MarketUserInfo {
  accountId: number;
  sub: string;
}

/** Who a tRPC procedure runs for, out of its context. */
export const marketIdentity = (ctx: object): MarketIdentity => {
  const { marketOidcAccessToken, marketUserInfo } = ctx as {
    marketOidcAccessToken?: string;
    marketUserInfo?: TrustedClientUserInfo;
  };
  return { accessToken: marketOidcAccessToken, userInfo: marketUserInfo };
};

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/**
 * Headers for a request sent to the Market without the SDK.
 *
 * @throws TrustedClientUnavailableError when the identity cannot be proven right now.
 */
export const getMarketIdentityHeaders = async ({
  accessToken,
  userInfo,
}: MarketIdentity): Promise<Record<string, string>> => {
  const trustedClientToken = userInfo && (await generateTrustedClientToken(userInfo));
  if (trustedClientToken) return { ...JSON_HEADERS, 'x-lobe-trust-token': trustedClientToken };
  if (accessToken) return { ...JSON_HEADERS, Authorization: `Bearer ${accessToken}` };

  return { ...JSON_HEADERS };
};

/**
 * Reads content from the Market that may be public.
 *
 * When the identity cannot be proven right now, it reads anonymously. If the Market does not show
 * the content to an anonymous caller, that failure is thrown instead of the Market's answer, which
 * would read as "not signed in". The SDK does the same for its own reads.
 */
export const readFromMarket = async (
  url: URL | string,
  identity: MarketIdentity,
): Promise<Response> => {
  let headers: Record<string, string>;
  let unavailable: TrustedClientUnavailableError | undefined;
  try {
    headers = await getMarketIdentityHeaders(identity);
  } catch (error) {
    unavailable = findTrustedClientUnavailable(error);
    if (!unavailable) throw error;
    log('No trusted client token, reading anonymously');
    headers = { ...JSON_HEADERS };
  }

  const response = await fetch(url, { headers, method: 'GET' });
  if (unavailable && [401, 403, 404].includes(response.status)) throw unavailable;
  return response;
};

/**
 * Whether an error means that nobody can say who the user is right now: this server got no token,
 * or the Market could not check the one it got. It is no answer to "does this user own it".
 */
export const isMarketIdentityUnavailable = (error: unknown): boolean =>
  !!findTrustedClientUnavailable(error) ||
  (error instanceof MarketAPIError && error.status === 503);

/**
 * The user's Market account, whose `accountId` is not the LobeHub user id. `null` when the user has
 * no usable Market identity.
 *
 * @throws TrustedClientUnavailableError when it cannot be known right now. A caller that treats
 *   this as "not the owner" would publish a second copy of what the user already owns.
 */
export const fetchMarketUserInfo = async (
  identity: MarketIdentity,
): Promise<MarketUserInfo | null> => {
  const headers = await getMarketIdentityHeaders(identity);
  if (!headers['x-lobe-trust-token'] && !headers.Authorization) {
    log('No authentication method available for fetching user info');
    return null;
  }

  let response: Response;
  try {
    // The public origin: the userinfo request belongs to the Market sign-in.
    response = await fetch(`${getMarketPublicBaseUrl()}/lobehub-oidc/userinfo`, {
      headers,
      method: 'GET',
    });
    if (response.ok) return (await response.json()) as MarketUserInfo;
  } catch (error) {
    log('Error fetching Market user info: %O', error);
    return null;
  }

  log('Failed to fetch Market user info: %s %s', response.status, response.statusText);
  if (response.status === 503) {
    throw new TrustedClientUnavailableError(
      new MarketAPIError(response.status, response.statusText),
    );
  }
  return null;
};
