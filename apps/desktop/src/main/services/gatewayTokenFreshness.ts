import type { GatewayClient } from '@lobechat/device-gateway-client';
import { decodeJwt } from 'jose';

export const TOKEN_EXPIRY_SKEW_MS = 60_000;

export interface TokenFreshnessLogger {
  info: (msg: string) => void;
  warn: (msg: string) => void;
}

/**
 * Extract userId (`sub` claim) from a JWT without verifying the signature.
 * The token is verified server-side; this is only used for routing and session matching.
 */
export function extractUserIdFromJwt(
  token: string,
  logger?: Pick<TokenFreshnessLogger, 'warn'>,
): string | null {
  try {
    const { sub } = decodeJwt(token);
    return typeof sub === 'string' && sub.length > 0 ? sub : null;
  } catch {
    logger?.warn('Failed to extract userId from JWT token');
    return null;
  }
}

/**
 * Return a personal access token that is not expired (within 60s skew),
 * refreshing via `tokenRefresher` and re-reading `tokenProvider` when needed.
 */
export async function resolveFreshPersonalToken(params: {
  expectedUserId?: string | null;
  logger: TokenFreshnessLogger;
  tokenProvider: (() => Promise<string | null>) | null;
  tokenRefresher: (() => Promise<{ error?: string; success: boolean }>) | null;
}): Promise<string | null> {
  const { expectedUserId, logger, tokenProvider, tokenRefresher } = params;
  const current = (await tokenProvider?.()) ?? null;
  if (!current) return null;

  const { isJwtExpired } = await import('@lobechat/device-gateway-client');
  if (!isJwtExpired(current, TOKEN_EXPIRY_SKEW_MS)) {
    if (expectedUserId && extractUserIdFromJwt(current, logger) !== expectedUserId) return null;
    return current;
  }

  if (!tokenRefresher) return null;

  logger.info('Personal access token is expired or expiring soon; refreshing before connecting');
  const result = await tokenRefresher();
  if (!result.success) {
    logger.warn(`Pre-connect token refresh failed: ${result.error || 'unknown error'}`);
    return null;
  }

  const next = (await tokenProvider?.()) ?? null;
  if (!next) return null;
  if (expectedUserId && extractUserIdFromJwt(next, logger) !== expectedUserId) return null;
  if (isJwtExpired(next, TOKEN_EXPIRY_SKEW_MS)) return null;
  return next;
}

/**
 * Tracks the latest connect token per workspace-share `GatewayClient` and builds
 * its `getToken` callback so reconnects only re-mint when the token is expiring.
 */
export class WorkspaceTokenTracker {
  private tokens = new WeakMap<GatewayClient, string>();

  set(client: GatewayClient, token: string): void {
    this.tokens.set(client, token);
  }

  createGetter(params: {
    getClient: () => GatewayClient;
    initialToken: string;
    isCurrentSession: () => boolean;
    mintToken: () => Promise<string | null | undefined>;
  }): () => Promise<string | null> {
    const { getClient, initialToken, isCurrentSession, mintToken } = params;

    return async () => {
      if (!isCurrentSession()) return null;
      const client = getClient();
      const current = this.tokens.get(client) ?? initialToken;
      const { isJwtExpired } = await import('@lobechat/device-gateway-client');
      if (!isJwtExpired(current, TOKEN_EXPIRY_SKEW_MS)) return current;
      const minted = await mintToken();
      if (!isCurrentSession() || !minted) return null;
      this.tokens.set(client, minted);
      return minted;
    };
  }
}
