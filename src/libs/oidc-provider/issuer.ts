import urlJoin from 'url-join';

import { appEnv } from '@/envs/app';
import { authEnv } from '@/envs/auth';

import { OIDC_ISSUER_PATH } from './routes';

/**
 * The origin the OIDC issuer is named on: `OIDC_ISSUER_ORIGIN`, else APP_URL's. Every URL the
 * provider hands out (discovery, endpoints, interaction redirects) is built from it, so it must
 * serve `/oidc`, `/oauth` and `/.well-known/oauth-authorization-server/oidc`. Requests on APP_URL
 * keep working: tokens are checked by signature and audience, not by issuer.
 */
export const oidcIssuerOrigin = () => new URL(authEnv.OIDC_ISSUER_ORIGIN || appEnv.APP_URL!).origin;

/** The issuer identifier, `<origin>/oidc`. */
export const oidcIssuerUrl = () => urlJoin(oidcIssuerOrigin(), OIDC_ISSUER_PATH);

/**
 * The issuer before `OIDC_ISSUER_ORIGIN` moved it: `<APP_URL>/oidc`. Grants created under it keep
 * it (see `grantIssuer.ts`); without the override it is the issuer itself.
 */
export const legacyOidcIssuerUrl = () => urlJoin(new URL(appEnv.APP_URL!).origin, OIDC_ISSUER_PATH);
