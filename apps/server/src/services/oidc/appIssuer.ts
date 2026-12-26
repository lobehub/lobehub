import { authEnv } from '@/envs/auth';
import { oidcIssuerUrl } from '@/libs/oidc-provider/issuer';

/** The issuer of the OIDC service on its own domain, when this deployment has both. */
const serviceIssuer = () => {
  const { OIDC_PUBLIC_URL: url, OIDC_SERVICE_URL: service } = authEnv;
  return service && url ? url.replace(/\/+$/, '') : undefined;
};

export interface AppIssuer {
  /** What the app has to be set up with. */
  issuer: string;
  /** The issuer that an older app should move to. */
  nextIssuer?: string;
}

/**
 * Tells the owner of an OAuth app which issuer to set it up with. The database says which apps use
 * the one of the OIDC service: it marks those that it creates.
 *
 * An app from before keeps the one at `APP_URL` until its owner says that it has moved. Its code
 * compares the issuer of the answers with the one it was set up with, so changing what it is told
 * on its own would break its login.
 */
export const oauthAppIssuer = (app: { issuerMigratedAt?: Date | null }): AppIssuer => {
  const next = serviceIssuer();
  if (next && app.issuerMigratedAt) return { issuer: next };
  return { issuer: oidcIssuerUrl(), nextIssuer: next };
};

/** Where an app that does not exist yet has to register itself. */
export const newAppIssuer = (): string => serviceIssuer() ?? oidcIssuerUrl();
