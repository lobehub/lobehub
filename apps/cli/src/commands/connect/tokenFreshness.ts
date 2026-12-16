import { isJwtExpired } from '@lobechat/device-gateway-client';

import { getValidToken } from '../../auth/refresh';
import type { ResolvedAuth } from '../../auth/resolveToken';
import { mintWorkspaceConnectToken } from '../../device/register';

const TOKEN_EXPIRY_SKEW_MS = 60_000;

/**
 * Non-exiting token provider for the main `GatewayClient` auto-reconnects:
 * refreshes expired user JWTs (and re-mints workspace connect tokens when in
 * `--workspace` mode) without killing the daemon on transient refresh errors.
 */
export function createMainGatewayTokenGetter(params: {
  getAuth: () => ResolvedAuth;
  getConnectToken: () => string;
  setAuth: (next: ResolvedAuth) => void;
  setConnectToken: (next: string) => void;
  workspaceId?: string;
}): () => Promise<string | undefined> {
  const { getAuth, getConnectToken, setAuth, setConnectToken, workspaceId } = params;

  return async () => {
    const current = getConnectToken();
    if (!isJwtExpired(current, TOKEN_EXPIRY_SKEW_MS)) return current;

    let auth = getAuth();

    if (workspaceId) {
      if (auth.tokenType === 'jwt' && isJwtExpired(auth.token, TOKEN_EXPIRY_SKEW_MS)) {
        const lookup = await getValidToken(60);
        if (lookup.status !== 'ok') return undefined;
        auth = { ...auth, token: lookup.credentials.accessToken, tokenType: 'jwt' };
        setAuth(auth);
      }

      const minted = await mintWorkspaceConnectToken(auth, workspaceId);
      setConnectToken(minted.token);
      return minted.token;
    }

    if (auth.tokenType !== 'jwt') return undefined;

    const lookup = await getValidToken(60);
    if (lookup.status !== 'ok') return undefined;

    const nextAuth: ResolvedAuth = {
      ...auth,
      token: lookup.credentials.accessToken,
      tokenType: 'jwt',
    };
    setAuth(nextAuth);
    setConnectToken(lookup.credentials.accessToken);
    return lookup.credentials.accessToken;
  };
}

/**
 * Token re-minting and freshness helpers for a workspace-share `GatewayClient`.
 */
export function createWorkspaceShareTokenController(params: {
  getAuth: () => ResolvedAuth;
  initialToken: string;
  setAuth: (next: ResolvedAuth) => void;
  workspaceId: string;
}) {
  const { getAuth, setAuth, workspaceId } = params;
  let liveToken = params.initialToken;

  const remintToken = async (): Promise<string> => {
    let auth = getAuth();
    if (auth.tokenType === 'jwt' && isJwtExpired(auth.token, TOKEN_EXPIRY_SKEW_MS)) {
      const lookup = await getValidToken(60);
      if (lookup.status === 'ok') {
        auth = { ...auth, token: lookup.credentials.accessToken, tokenType: 'jwt' };
        setAuth(auth);
      }
    }
    const minted = await mintWorkspaceConnectToken(auth, workspaceId);
    liveToken = minted.token;
    return minted.token;
  };

  const getToken = async (): Promise<string> => {
    if (!isJwtExpired(liveToken, TOKEN_EXPIRY_SKEW_MS)) return liveToken;
    return remintToken();
  };

  return {
    getLiveToken: () => liveToken,
    getToken,
    remintToken,
  };
}

/**
 * Bind proactive refresh, `auth_expired`, and single-retry `auth_failed`
 * token recovery onto a workspace-share `GatewayClient`.
 */
export function bindWorkspaceShareAuthLifecycle(params: {
  closeConnection: () => void;
  entry: { cancelRefresh: (() => void) | null };
  error: (msg: string) => void;
  info: (msg: string) => void;
  isCurrentClient: () => boolean;
  scheduleRefresh: (
    token: string,
    refresh: () => Promise<string | undefined>,
  ) => (() => void) | null;
  tokens: ReturnType<typeof createWorkspaceShareTokenController>;
  workspaceId: string;
  wsClient: {
    on: (event: string, listener: (...args: any[]) => void) => unknown;
    reconnect: () => Promise<void>;
    updateToken: (token: string) => void;
  };
}): void {
  const {
    closeConnection,
    entry,
    error,
    info,
    isCurrentClient,
    scheduleRefresh,
    tokens,
    workspaceId,
    wsClient,
  } = params;
  let wsAuthRetried = false;

  const startRefresh = (): (() => void) | null =>
    scheduleRefresh(tokens.getLiveToken(), async () => {
      const newToken = await tokens.remintToken();
      if (!isCurrentClient()) return undefined;
      wsClient.updateToken(newToken);
      entry.cancelRefresh = startRefresh();
      return newToken;
    });
  entry.cancelRefresh = startRefresh();

  const remintAndReconnect = async (): Promise<boolean> => {
    try {
      const newToken = await tokens.remintToken();
      if (!isCurrentClient()) return true;
      wsClient.updateToken(newToken);
      entry.cancelRefresh?.();
      entry.cancelRefresh = startRefresh();
      await wsClient.reconnect();
      return true;
    } catch {
      return false;
    }
  };

  wsClient.on('connected', () => {
    wsAuthRetried = false;
  });

  wsClient.on('auth_expired', async () => {
    if (!isCurrentClient()) return;
    info(`Workspace ${workspaceId} connect token expired. Re-minting...`);
    if (await remintAndReconnect()) return;
    if (!isCurrentClient()) return;
    error(`Could not refresh workspace ${workspaceId} connect token. Closing share connection.`);
    closeConnection();
  });

  wsClient.on('auth_failed', async (reason: string) => {
    if (!isCurrentClient()) return;
    if (!wsAuthRetried) {
      wsAuthRetried = true;
      info(
        `Workspace ${workspaceId} authentication failed (${reason}). Re-minting connect token...`,
      );
      if (await remintAndReconnect()) return;
    }
    if (!isCurrentClient()) return;
    error(`Workspace ${workspaceId} authentication failed: ${reason}. Closing share connection.`);
    closeConnection();
  });
}
