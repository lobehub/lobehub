import type { LoaderFunctionArgs } from 'react-router';

import { PRE_PAINT_HYDRATE_TIMEOUT, settleWithin } from '@/libs/replica/prePaint';
import { agentDocumentActions } from '@/store/agentDocument';
import { agentOwnedSkillActions } from '@/store/agentOwnedSkill';

/**
 * Route loader for one of the agent's own skills (`/agent/:aid/skills/:skillId`).
 *
 * Route loaders run before React commits the route: the only point where the
 * persisted rows (an async IndexedDB read) can land before the page paints a
 * loader. Seeds everything the first frame shows: the sidebar's skill list, the
 * skill's content, and the document list behind the Documents tab.
 */
export const agentSkillPageLoader = async ({
  params,
}: Pick<LoaderFunctionArgs, 'params'>): Promise<null> => {
  await settleWithin(
    Promise.all([
      agentDocumentActions.preHydrateDocumentList(params.aid),
      agentOwnedSkillActions.preHydrateSkillPage({ agentId: params.aid, skillId: params.skillId }),
    ]),
    PRE_PAINT_HYDRATE_TIMEOUT,
  );

  return null;
};
