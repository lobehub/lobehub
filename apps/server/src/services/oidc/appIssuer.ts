import { z } from 'zod';

import { oidcIssuerUrl } from '@/libs/oidc-provider/issuer';
import { EdgeConfig } from '@/server/services/edgeConfig';
import { isPublicHttpsUrl } from '@/server/utils/publicHttpsUrl';

const configSchema = z.object({
  enabled: z.boolean(),
  issuer: z.string().refine(isPublicHttpsUrl, 'must be a public https URL'),
  since: z.iso.datetime({ offset: true }),
});

/** The `oauth_app_issuer` item while it is switched on. Nothing depends on it, so it never throws. */
const readConfigured = async () => {
  if (!EdgeConfig.isEnabled()) return null;
  try {
    const value = await new EdgeConfig().getValue('oauth_app_issuer');
    if (!value) return null;
    const { enabled, issuer, since } = configSchema.parse(value);
    return enabled ? { issuer, since: new Date(since) } : null;
  } catch (error) {
    console.error('[OAuth apps] oauth_app_issuer cannot be used:', error);
    return null;
  }
};

/**
 * Tells the owner of an OAuth app which issuer to set it up with: by default
 * the one at `APP_URL`, or for new apps the `oauth_app_issuer` item of Edge
 * Config.
 *
 * An app that exists keeps the one it was shown. Its code compares the issuer
 * of the answers with the one it was set up with, and mixing addresses of the
 * two would break its login. Either address works for every app.
 */
export const oauthAppIssuers = async (): Promise<(createdAt: Date) => string> => {
  const configured = await readConfigured();
  return (createdAt) =>
    configured && createdAt >= configured.since ? configured.issuer : oidcIssuerUrl();
};
