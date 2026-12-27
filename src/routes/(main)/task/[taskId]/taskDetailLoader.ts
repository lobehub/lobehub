import type { LoaderFunctionArgs } from 'react-router';

import { getActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { PRE_PAINT_HYDRATE_TIMEOUT, settleWithin } from '@/libs/replica/prePaint';
import { getTaskStoreState } from '@/store/task';

// Route loaders run before React commits the route: the only point where the
// persisted detail (an async storage read, found through the persisted
// `identifier → id` row) can land before the page paints its skeleton. A
// reload or a new tab then shows the local copy on the first frame while the
// mounted sync revalidates it.
export const taskDetailLoader = async ({
  params,
}: Pick<LoaderFunctionArgs, 'params'>): Promise<null> => {
  if (!params.taskId) return null;
  // The URL → workspace switch runs after the route commits, so while the URL
  // enters another workspace the active scope is still the one being left;
  // reading it would seed the wrong partition. Leave that to the page's sync.
  if ((params.workspaceSlug ?? null) !== getActiveWorkspaceSlug()) return null;

  await settleWithin(
    getTaskStoreState().preHydrateTaskDetail(params.taskId),
    PRE_PAINT_HYDRATE_TIMEOUT,
  );

  return null;
};
