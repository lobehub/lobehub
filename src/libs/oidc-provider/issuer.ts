import urlJoin from 'url-join';

import { appEnv } from '@/envs/app';

import { OIDC_ISSUER_PATH } from './routes';

/**
 * The origin the OIDC issuer is named on: APP_URL's. Every URL the provider hands out (discovery,
 * endpoints, interaction redirects) is built from it.
 */
export const oidcIssuerOrigin = () => new URL(appEnv.APP_URL!).origin;

/** The issuer identifier, `<origin>/oidc`. */
export const oidcIssuerUrl = () => urlJoin(oidcIssuerOrigin(), OIDC_ISSUER_PATH);

/**
 * The issuer that discovery on APP_URL's own host describes, also when the provider names another
 * one: clients that discovered it there keep comparing against it.
 */
export const legacyOidcIssuerUrl = () => urlJoin(new URL(appEnv.APP_URL!).origin, OIDC_ISSUER_PATH);
