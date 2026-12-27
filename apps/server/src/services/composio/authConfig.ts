import { TRPCError } from '@trpc/server';

import { getServerComposioAuthConfigId } from '@/config/composio';
import type { getComposioClient } from '@/libs/composio';

/**
 * The auth config accounts of an app are linked under. Prefers a
 * pre-configured one (e.g. a custom/white-label config created in the Composio
 * dashboard), pinned per toolkit via env. Falls back to an existing config of
 * this toolkit, and finally to auto-creating a Composio-managed one.
 */
export const resolveComposioAuthConfigId = async (
  composioClient: ReturnType<typeof getComposioClient>,
  { appSlug, identifier }: { appSlug: string; identifier: string },
): Promise<string> => {
  let authConfigId = getServerComposioAuthConfigId(identifier);
  if (!authConfigId) {
    const authConfigs = await (composioClient.authConfigs as any).list();
    let authConfig = authConfigs?.items?.find(
      (c: any) => c.toolkit?.slug?.toLowerCase() === appSlug.toLowerCase(),
    );
    if (!authConfig) {
      authConfig = await (composioClient.authConfigs as any).create(appSlug, {
        name: appSlug,
        type: 'use_composio_managed_auth',
      });
    }
    authConfigId = authConfig.id;
  }

  if (!authConfigId) {
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: `Failed to resolve a Composio auth config for "${appSlug}".`,
    });
  }
  return authConfigId;
};
