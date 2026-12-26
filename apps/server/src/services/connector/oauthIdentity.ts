import { OFFICIAL_CLOUD_URL, OFFICIAL_URL } from '@lobechat/const';
import type { ConnectorOIDCConfig } from '@lobechat/types';
import { z } from 'zod';

import { appEnv } from '@/envs/app';
import { EdgeConfig } from '@/server/services/edgeConfig';
import { isPublicHttpsUrl } from '@/server/utils/publicHttpsUrl';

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

/** The identity at `APP_URL`: the default, and the only one without Edge Config. */
export const getAppConnectorOAuthIdentity = (): ConnectorOAuthIdentity =>
  identityAt(connectorCallbackOrigins()[0]);

const publicHttpsUrl = z.string().refine(isPublicHttpsUrl, 'must be a public https URL');

const configSchema = z.object({
  callbackUrl: publicHttpsUrl,
  clientMetadataUrl: publicHttpsUrl,
  enabled: z.boolean(),
  redirectUri: publicHttpsUrl,
});

/** The `connector_oauth_identity` item, `null` when it is not set. Throws when it cannot be read. */
const readConfiguredIdentity = async () => {
  if (!EdgeConfig.isEnabled()) return null;
  const value = await new EdgeConfig().getValue('connector_oauth_identity');
  return value ? configSchema.parse(value) : null;
};

/** The stored identity cannot be told apart from an outdated one right now. */
export class ConnectorOAuthIdentityUnavailableError extends Error {
  constructor(options?: ErrorOptions) {
    super('Could not read how this connector identifies itself. Try again in a moment.', options);
    this.name = 'ConnectorOAuthIdentityUnavailableError';
  }
}

/**
 * The identity a connector authorizes with.
 *
 * Its client is registered with the external server under one redirect URI, and
 * the tokens of every account belong to that client. So a connector keeps the
 * identity it started with, also when new connectors get another one. The
 * stored redirect URI is only followed while it is one of ours: after a
 * self-hosted deployment moved to another `APP_URL`, the current one applies.
 *
 * New connectors use the `connector_oauth_identity` item of Edge Config when it
 * is switched on, else `APP_URL`.
 */
export const resolveConnectorOAuthIdentity = async (params: {
  /** Whether the caller waits for the result at `callbackUrl`, not at `redirectUri`. */
  acceptsCallbackUrl?: boolean;
  existing?: Pick<ConnectorOIDCConfig, 'clientId' | 'redirectUri'> | null;
}): Promise<ConnectorOAuthIdentity> => {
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

  let configured: Awaited<ReturnType<typeof readConfiguredIdentity>>;
  try {
    configured = await readConfiguredIdentity();
  } catch (error) {
    console.error('[connector OAuth] connector_oauth_identity cannot be used:', error);
    // Falling back would give a connector of the configured identity another
    // client, and end the accounts it has.
    if (stored) throw new ConnectorOAuthIdentityUnavailableError({ cause: error });
    return app;
  }
  if (!configured) return app;

  const { enabled, ...identity } = configured;
  if (stored) return stored === identity.redirectUri ? identity : app;
  return enabled && params.acceptsCallbackUrl ? identity : app;
};
