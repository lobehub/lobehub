import { isDesktop } from '@lobechat/const';
import type { ConnectorOAuthIpc } from '@lobechat/electron-client-ipc/types';

import { ensureElectronIpc } from '@/utils/electron/ipc';

export class ConnectorOAuthError extends Error {
  constructor(public readonly reason: 'blocked' | 'dismissed' | 'failed' | 'timeout') {
    super(`Connector OAuth ${reason}`);
  }
}

/** A started authorization: where to send the user, and where the result comes from. */
export interface ConnectorAuthorization {
  authorizationUrl: string;
  /**
   * The server's callback page. Servers before it was reported finish at the
   * `redirect_uri` of the authorization URL.
   */
  callbackUrl?: string;
}

/**
 * Whether the authorization window started here follows `callbackUrl`. The
 * desktop app opens it natively, and may be older than this page.
 */
export const acceptsConnectorCallbackUrl = async (): Promise<boolean> => {
  if (!isDesktop) return true;
  const oauth: ConnectorOAuthIpc = ensureElectronIpc().connectorOAuth;
  return oauth.acceptsCallbackUrl().catch(() => false);
};

/** The account a callback reports it stored, and how. */
export interface ConnectorOAuthOutcome {
  linkId: string;
  outcome: 'created' | 'matchedExisting' | 'reauthorized';
}

const OUTCOMES = new Set<string>(['created', 'matchedExisting', 'reauthorized']);
const reportedOutcome = (data: {
  linkId?: unknown;
  outcome?: unknown;
}): ConnectorOAuthOutcome | undefined =>
  typeof data.linkId === 'string' && typeof data.outcome === 'string' && OUTCOMES.has(data.outcome)
    ? { linkId: data.linkId, outcome: data.outcome as ConnectorOAuthOutcome['outcome'] }
    : undefined;

/** Must be called synchronously from the click, before validation or network IO. */
export const openConnectorOAuthPopup = () =>
  isDesktop
    ? undefined
    : window.open('about:blank', 'lobe-connector-oauth', 'width=600,height=720');

/**
 * Navigate and wait for the server callback, not messages from the provider.
 * Resolves with the account the callback reports, when its message carries
 * one (the native window reports success alone).
 */
export const waitForConnectorOAuth = async (
  popup: Window | null | undefined,
  connectorId: string,
  { authorizationUrl, callbackUrl }: ConnectorAuthorization,
  signal?: AbortSignal,
  freshSession?: boolean,
): Promise<ConnectorOAuthOutcome | undefined> => {
  signal?.throwIfAborted();
  if (isDesktop) {
    // Native ownership survives provider COOP headers that sever window.opener.
    const oauth: ConnectorOAuthIpc = ensureElectronIpc().connectorOAuth;
    const requestId = crypto.randomUUID();
    const onAbort = () => {
      oauth.cancel({ requestId }).catch((error: unknown) => {
        console.error('Failed to cancel native connector authorization', error);
      });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await oauth.authorize({
        authorizationUrl,
        callbackUrl,
        connectorId,
        requestId,
        freshSession,
      });
      if (signal?.aborted) throw new ConnectorOAuthError('dismissed');
      if (result !== 'success') throw new ConnectorOAuthError(result);
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
    return;
  }
  if (!popup) throw new ConnectorOAuthError('blocked');

  // The server supplies both addresses; only its callback may settle the flow.
  const callback = callbackUrl ?? new URL(authorizationUrl).searchParams.get('redirect_uri');
  const callbackOrigin = callback ? new URL(callback).origin : window.location.origin;

  return new Promise((resolve, reject) => {
    const finish = (error?: ConnectorOAuthError, outcome?: ConnectorOAuthOutcome) => {
      signal?.removeEventListener('abort', onAbort);
      window.removeEventListener('message', onMessage);
      clearInterval(timer);
      clearTimeout(timeout);
      if (!popup.closed) popup.close();
      if (error) reject(error);
      else resolve(outcome);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== callbackOrigin || event.source !== popup) return;
      const data = event.data;
      if (!data || data.type !== 'lobe-connector-oauth') return;
      // Early callback failures (e.g. access_denied) have no connector ID.
      if (data.connectorId && data.connectorId !== connectorId) return;
      if (data.success === true && data.connectorId === connectorId)
        finish(undefined, reportedOutcome(data));
      else if (data.success === false) finish(new ConnectorOAuthError('failed'));
    };
    const onAbort = () => finish(new ConnectorOAuthError('dismissed'));

    window.addEventListener('message', onMessage);
    const timer = setInterval(() => {
      if (popup.closed) finish(new ConnectorOAuthError('dismissed'));
    }, 800);
    const timeout = setTimeout(() => finish(new ConnectorOAuthError('timeout')), 5 * 60_000);
    signal?.addEventListener('abort', onAbort, { once: true });

    if (popup.closed) {
      finish(new ConnectorOAuthError('dismissed'));
      return;
    }
    try {
      popup.location.href = authorizationUrl;
    } catch {
      finish(new ConnectorOAuthError('failed'));
    }
  });
};
