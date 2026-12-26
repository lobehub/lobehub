import { authEnv } from '@/envs/auth';
import { oidcIssuerUrl } from '@/libs/oidc-provider/issuer';

/** The issuer of new OAuth apps and since when they have it, if it is not the one at `APP_URL`. */
const newAppIssuer = () => {
  const { OAUTH_APP_ISSUER_SINCE: since, OIDC_PUBLIC_URL: url } = authEnv;
  return since && url ? { issuer: url.replace(/\/+$/, ''), since } : undefined;
};

interface AppAge {
  createdAt: Date;
  issuerMigratedAt?: Date | null;
}

export interface AppIssuer {
  /** What the app has to be set up with. */
  issuer: string;
  /** The issuer that an older app should move to. */
  nextIssuer?: string;
}

/**
 * Tells the owner of an OAuth app which issuer to set it up with: the one at
 * `APP_URL`, or `OIDC_PUBLIC_URL` for apps created since `OAUTH_APP_ISSUER_SINCE`.
 *
 * An app from before keeps the one it was shown until its owner says that it
 * has moved. Its code compares the issuer of the answers with the one it was
 * set up with, so changing what it is told on its own would break its login.
 */
export const oauthAppIssuer = ({ createdAt, issuerMigratedAt }: AppAge): AppIssuer => {
  const next = newAppIssuer();
  if (next && (issuerMigratedAt ?? createdAt) >= next.since) return { issuer: next.issuer };
  // Moving before it is in effect would not count.
  const nextIssuer = next && next.since <= new Date() ? next.issuer : undefined;
  return { issuer: oidcIssuerUrl(), nextIssuer };
};

/** Apps created or moved since then may not use the issuer at `APP_URL`: they were shown another one. */
export const appsRefusedSince = (): Date | undefined => newAppIssuer()?.since;
