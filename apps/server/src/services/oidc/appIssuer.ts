import { z } from 'zod';

import { oidcIssuerUrl } from '@/libs/oidc-provider/issuer';
import { EdgeConfig } from '@/server/services/edgeConfig';
import { isPublicHttpsUrl } from '@/server/utils/publicHttpsUrl';

const configSchema = z.object({
  enabled: z.boolean(),
  issuer: z.string().refine(isPublicHttpsUrl, 'must be a public https URL'),
  since: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
});

/** The `oauth_app_issuer` item while it is switched on. Apps work without it, so it never throws. */
const readConfigured = async () => {
  if (!EdgeConfig.isEnabled()) return null;
  // The store logs a failed read itself, at most once a minute.
  const value = await new EdgeConfig().getValue('oauth_app_issuer').catch(() => null);
  if (!value) return null;
  const { data, error } = configSchema.safeParse(value);
  if (error) console.error('[OAuth apps] oauth_app_issuer is not valid:', error);
  return data?.enabled ? data : null;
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
 * Tells the owner of an OAuth app which issuer to set it up with: by default
 * the one at `APP_URL`, or for new apps the `oauth_app_issuer` item of Edge
 * Config.
 *
 * An app from before keeps the one it was shown until its owner says that it
 * has moved. Its code compares the issuer of the answers with the one it was
 * set up with, so changing what it is told on its own would break its login.
 */
export const oauthAppIssuers = async (): Promise<(app: AppAge) => AppIssuer> => {
  const configured = await readConfigured();
  return ({ createdAt, issuerMigratedAt }) => {
    if (configured && (issuerMigratedAt ?? createdAt) >= configured.since)
      return { issuer: configured.issuer };
    // Moving before the item is in effect would not count.
    const nextIssuer = configured && configured.since <= new Date() ? configured.issuer : undefined;
    return { issuer: oidcIssuerUrl(), nextIssuer };
  };
};

/** Apps created or moved since then may not use the issuer at `APP_URL`: they were shown another one. */
export const appsRefusedSince = async (): Promise<Date | undefined> =>
  (await readConfigured())?.since;
