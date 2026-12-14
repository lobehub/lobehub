import { TRPCError } from '@trpc/server';

import type { LobeChatDatabase } from '../../type';

/**
 * Checks a non-empty `featuredWorkIds` patch inside the config update's transaction and throws to
 * reject it. Which Works may be featured is decided by the deployment that ships the share
 * profile.
 */
export type FeaturedWorksValidator = (
  tx: LobeChatDatabase,
  agentId: string,
  workIds: string[],
) => Promise<void>;

/** Without a validator a non-empty selection is rejected; clearing it always passes. */
export const assertFeaturedWorks = async (
  validate: FeaturedWorksValidator | undefined,
  tx: LobeChatDatabase,
  agentId: string,
  workIds: string[] | undefined,
) => {
  if (!workIds?.length) return;
  if (!validate) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Featured works are not available on this deployment',
    });
  }
  await validate(tx, agentId, workIds);
};
