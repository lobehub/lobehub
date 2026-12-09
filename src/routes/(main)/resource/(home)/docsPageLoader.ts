import { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import type { LoaderFunctionArgs } from 'react-router';

import { getActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { PRE_PAINT_HYDRATE_TIMEOUT, settleWithin } from '@/libs/replica/prePaint';
import { useAgentStore } from '@/store/agent';

/**
 * Seed the persisted page agent before `/resource/page/:id` commits.
 *
 * `PageAgentProvider` wraps the whole page editor and holds it on a skeleton
 * until the page agent's id is known. Its mount-time sync reads IndexedDB only
 * after the route has painted, so every reload waited on that read; a route
 * loader is the one place it can land before the first paint.
 */
export const docsPageLoader = async ({ params }: LoaderFunctionArgs): Promise<null> => {
  // A navigation into another workspace runs this loader before the destination
  // commits and switches the cache scope; seeding now would read the space being
  // left. The provider hydrates on mount once the scope has switched.
  if ((params.workspaceSlug ?? null) !== getActiveWorkspaceSlug()) return null;

  await settleWithin(
    useAgentStore.getState().preHydrateBuiltinAgent(BUILTIN_AGENT_SLUGS.pageAgent),
    PRE_PAINT_HYDRATE_TIMEOUT,
  );

  return null;
};
