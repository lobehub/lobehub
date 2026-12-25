import type { IncomingMessage } from 'node:http';

import Provider from 'oidc-provider';

import { oidcIssuerUrl } from './issuer';

/**
 * A grant keeps the issuer it was created under. The separate OIDC service (`OIDC_SERVICE_URL`)
 * uses the same tables and names itself in the grants of its own domain. When a deployment goes
 * back to this provider, or moves to another APP_URL, those logins are still renewed here, and a
 * client that validates `iss` (OIDC Core §3.1.3.7, RFC 9207) compares every ID token, JWT access
 * token and authorization response against the issuer it discovered.
 *
 * oidc-provider takes a single issuer at construction and reads `provider.issuer` whenever it
 * signs or answers, so the provider's `issuer` is replaced by a getter that resolves it for the
 * request being served (oidc-provider keeps that request's context in `Provider.ctx`).
 */

/** Key in a grant's stored `data` holding the issuer the grant was created under. */
export const GRANT_ISSUER_KEY = 'lobeIssuer';

const GRANT_ISSUERS = Symbol('lobe.oidc.grantIssuers');
const REQUEST_ISSUER = Symbol('lobe.oidc.requestIssuer');

type IssuerContext = {
  [GRANT_ISSUERS]?: Map<string, string>;
  oidc?: { entities?: { Grant?: { jti?: string } } };
  req?: { [REQUEST_ISSUER]?: string };
};

/** The issuer a stored grant belongs to. Grants stored before the issuer was recorded are ours. */
export const grantIssuerOf = (data: Record<string, unknown> | undefined): string => {
  const issuer = data?.[GRANT_ISSUER_KEY];
  return typeof issuer === 'string' ? issuer : oidcIssuerUrl();
};

/**
 * Grant data to store: a new grant records the current issuer, an updated one keeps the issuer of
 * the row it replaces (an authorization that reuses an old grant must not move it).
 */
export const withGrantIssuer = (
  payload: Record<string, unknown>,
  previous: Record<string, unknown> | undefined,
): Record<string, unknown> => ({ ...payload, [GRANT_ISSUER_KEY]: grantIssuerOf(previous) });

/** Called when the adapter loads a grant, so the request serving it can answer with its issuer. */
export const rememberGrantIssuer = (grantId: string, data: Record<string, unknown> | undefined) => {
  const ctx = Provider.ctx as IssuerContext | undefined;
  if (!ctx || !data) return;
  (ctx[GRANT_ISSUERS] ??= new Map()).set(grantId, grantIssuerOf(data));
};

/** Pins the issuer of one request before the provider sees it (discovery on the old origin). */
export const setRequestIssuer = (req: IncomingMessage, issuer: string) => {
  (req as IssuerContext['req'] & IncomingMessage)[REQUEST_ISSUER] = issuer;
};

export const issuerForContext = (ctx: IssuerContext | undefined, fallback: string): string => {
  const pinned = ctx?.req?.[REQUEST_ISSUER];
  if (pinned) return pinned;

  const grantId = ctx?.oidc?.entities?.Grant?.jti;
  return (grantId && ctx?.[GRANT_ISSUERS]?.get(grantId)) || fallback;
};

/** Makes `provider.issuer` follow the request being served; outside a request it stays as built. */
export const followRequestIssuer = (provider: Provider) => {
  const fallback = provider.issuer;
  Object.defineProperty(provider, 'issuer', {
    configurable: true,
    enumerable: true,
    get: () => issuerForContext(Provider.ctx as IssuerContext | undefined, fallback),
  });
};
