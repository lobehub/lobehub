import type { Configuration } from 'oidc-provider';

import { businessClientIdMetadataDocument } from '@/business/server/oidcResources';

import { isOpened } from './businessResources';
import { askConsentForOfflineAccess } from './offlineAccess';
import { MAX_CLIENT_NAME_LENGTH } from './openPlatform';

/**
 * Clients that are identified by the URL of their metadata (OAuth Client ID Metadata Document).
 * Whoever has a website can have one, and nobody has registered it here, so it gets less than a
 * registered app. `go/oidc/provider/documents.go` has the same rules.
 */

/** CIMD, configured by the deployment; off in the open-source build. */
type ClientIdMetadataDocumentFeature = NonNullable<
  NonNullable<Configuration['features']>['clientIdMetadataDocument']
>;

/** Letters and marks that show nothing. */
const INVISIBLE_LETTERS = ['\u034F', '\u115F', '\u1160', '\u17B4', '\u17B5', '\u3164', '\uFFA0'];

/** What the database can keep. */
const MAX_CLIENT_ID_LENGTH = 255;

/**
 * Every other way to get a token leaves out the redirect to an address of the client, so a stranger
 * could use the client's name.
 */
const GRANT_TYPES = new Set(['authorization_code', 'refresh_token']);

export const isUrlClient = (clientId: string | undefined): clientId is string =>
  !!clientId && /^https:\/\//i.test(clientId);

/** A client that the deployment knows, and has not only read about in a document. */
const isKnown = (clientId: string) =>
  businessClientIdMetadataDocument()?.isKnown?.(clientId) ?? false;

/**
 * Whether the client may ask for this resource. One that the deployment does not know only gets
 * tokens for a resource with a scope of its own, such as the MCP endpoint, never for the API.
 */
export const mayUseResource = (clientId: string | undefined, indicator: string) =>
  !isUrlClient(clientId) || isKnown(clientId) || isOpened(indicator);

const isOwnAddress = (clientId: string, uri: string) =>
  URL.parse(uri)?.origin === new URL(clientId).origin;

/** Whether the pages may show the client's logo. A stranger could take the logo of someone else. */
export const mayShowLogo = (clientId: string) => !isUrlClient(clientId) || isKnown(clientId);

/** Whether the pages may link to this address, such as the client's privacy policy. */
export const mayLinkTo = (clientId: string, uri: string) =>
  mayShowLogo(clientId) || isOwnAddress(clientId, uri);

/**
 * The consent page shows the name above the host that tells who the client is. A long or an empty
 * name, or one with line breaks or a changed direction of writing, could hide the host.
 */
const isPlainName = (name: string | undefined) =>
  !name ||
  (name.length <= MAX_CLIENT_NAME_LENGTH &&
    /[\p{L}\p{N}]/u.test(name) &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) &&
    !INVISIBLE_LETTERS.some((letter) => name.includes(letter)));

export const clientIdMetadataDocumentFeature = (): ClientIdMetadataDocumentFeature => {
  const cimd = businessClientIdMetadataDocument();
  if (!cimd) return { enabled: false };
  return {
    ack: 'draft-03',
    // The only hook between loading such a client, which happens for every request, and the checks
    // of the request.
    allowClient: (ctx, client) => {
      const allowed = cimd.allowClient({
        clientId: client.clientId,
        clientName: client.clientName,
        redirectUris: [...(client.redirectUris ?? [])],
      });
      if (!allowed || !isPlainName(client.clientName)) return false;
      // A stranger would pick what the server loads.
      if (client.jwksUri && !isOwnAddress(client.clientId, client.jwksUri)) return false;
      // An answer with a token in it needs no proof of the client (PKCE), and the page after a
      // sign-out could be anywhere, reached through a link to LobeHub.
      if (!client.responseTypes?.includes('code')) return false;
      const grantTypes = client.grantTypes?.filter((it) => GRANT_TYPES.has(it));
      Object.assign(client, { grantTypes, postLogoutRedirectUris: [], responseTypes: ['code'] });
      askConsentForOfflineAccess(ctx, client);
      return true;
    },
    allowFetch: (_ctx, clientId) =>
      clientId.length <= MAX_CLIENT_ID_LENGTH && cimd.allowFetch(clientId),
    enabled: true,
  };
};
