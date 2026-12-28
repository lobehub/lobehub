import { OFFICIAL_CLOUD_URL, OFFICIAL_URL } from '@lobechat/const';
import type { ConnectorOIDCConfig } from '@lobechat/types';

import { appEnv } from '@/envs/app';
import { authEnv } from '@/envs/auth';

export const CONNECTOR_OAUTH_CALLBACK_PATH = '/oauth/connector/callback';
export const CONNECTOR_CLIENT_METADATA_PATH = '/oauth/connector/client-metadata.json';

/** The addresses an external authorization server knows LobeHub by. */
export interface ConnectorOAuthIdentity {
  /**
   * The page that finishes the authorization and reports the result. The same
   * as `redirectUri`, unless that address only passes the browser on.
   */
  callbackUrl: string;
  /** Client ID Metadata Document (CIMD, SEP-991); its URL is the client_id. */
  clientMetadataUrl: string;
  /** What is registered with the authorization server and sent to it. */
  redirectUri: string;
}

/**
 * The official cloud serves one app on two hosts, and `APP_URL` names only one
 * of them: the addresses at the other host work as well.
 */
export const connectorCallbackOrigins = (): string[] => {
  if (!appEnv.APP_URL) {
    throw new Error('APP_URL is not configured; cannot build connector OAuth URLs');
  }
  const { origin } = new URL(appEnv.APP_URL);
  const official = [OFFICIAL_URL, OFFICIAL_CLOUD_URL];
  return official.includes(origin)
    ? [origin, ...official.filter((item) => item !== origin)]
    : [origin];
};

const identityAt = (origin: string): ConnectorOAuthIdentity => {
  const callback = new URL(CONNECTOR_OAUTH_CALLBACK_PATH, origin).toString();
  return {
    callbackUrl: callback,
    clientMetadataUrl: new URL(CONNECTOR_CLIENT_METADATA_PATH, origin).toString(),
    redirectUri: callback,
  };
};

/** The identity at `APP_URL`: the default, and the only one without `CONNECTOR_OAUTH_URL`. */
export const getAppConnectorOAuthIdentity = (): ConnectorOAuthIdentity =>
  identityAt(connectorCallbackOrigins()[0]);

/**
 * The identity at `CONNECTOR_OAUTH_URL`. Whatever answers there passes the browser on to the
 * callback page of this deployment, which is on the main site for the official cloud.
 */
const getConfiguredIdentity = (): ConnectorOAuthIdentity | undefined => {
  const base = authEnv.CONNECTOR_OAUTH_URL?.replace(/\/+$/, '');
  if (!base) return undefined;
  const origins = connectorCallbackOrigins();
  const home = origins.includes(OFFICIAL_CLOUD_URL) ? OFFICIAL_CLOUD_URL : origins[0];
  return {
    callbackUrl: identityAt(home).callbackUrl,
    clientMetadataUrl: `${base}/client-metadata.json`,
    redirectUri: `${base}/callback`,
  };
};

/**
 * The identity a connector authorizes with.
 *
 * Its client is registered with the external server under one redirect URI, and
 * the tokens of every account belong to that client. So a connector keeps the
 * identity it started with, also when new connectors get another one. The
 * stored redirect URI is only followed while it is one of ours: after a
 * self-hosted deployment moved to another `APP_URL`, the current one applies.
 *
 * New connectors use `CONNECTOR_OAUTH_URL` when it is set, else `APP_URL`.
 */
export const resolveConnectorOAuthIdentity = (params: {
  /** Whether the caller waits for the result at `callbackUrl`, not at `redirectUri`. */
  acceptsCallbackUrl?: boolean;
  existing?: Pick<ConnectorOIDCConfig, 'clientId' | 'redirectUri'> | null;
}): ConnectorOAuthIdentity => {
  const app = getAppConnectorOAuthIdentity();
  const stored = params.existing?.redirectUri;

  if (stored) {
    const own = connectorCallbackOrigins()
      .map(identityAt)
      .find((identity) => identity.redirectUri === stored);
    if (own) return own;
  } else if (params.existing?.clientId) {
    // A client from before the redirect URI was stored with it, or one the user
    // registered through a caller that only knows the address at `APP_URL`.
    return app;
  }

  const configured = getConfiguredIdentity();
  if (!configured) return app;
  if (stored) return stored === configured.redirectUri ? configured : app;
  return params.acceptsCallbackUrl ? configured : app;
};
