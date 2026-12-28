import { useMemo, useState } from 'react';

import { useLocateSkill } from '@/features/AgentOwnedSkillModal/useLocateSkill';
import {
  type AgentOwnedSkillDetailViewStore,
  createDetailViewStore,
} from '@/features/AgentOwnedSkillModal/viewStore';
import { isTrpcErrorCode } from '@/utils/trpcError';

export interface PortalSkillState {
  /** Undefined until the owner is known, as the link may carry only the skill id, and for a library skill. */
  agentId?: string;
  /** Why the skill could not be found: it is gone, or the lookup itself failed. */
  failure?: 'loadFailed' | 'notFound';
  /** No agent owns it: the library has it. */
  inLibrary: boolean;
  /** The skill's name as the lookup returned it, shown until the detail loads. */
  name?: string;
  retry: () => void;
  skillId: string;
  /** The readable title of a library skill, when it has one. */
  title?: string;
  viewStore: AgentOwnedSkillDetailViewStore;
}

/** One skill shown in the portal: where it lives, looked up when the link did not name its owner. */
export const usePortalSkillState = (skillId: string, linkedAgentId?: string): PortalSkillState => {
  const [viewStore] = useState(createDetailViewStore);
  const { data, error, mutate } = useLocateSkill(linkedAgentId ? null : skillId);
  const agentId = linkedAgentId ?? data?.agentId;
  const failure =
    agentId || data || !error
      ? undefined
      : isTrpcErrorCode(error, 'NOT_FOUND')
        ? 'notFound'
        : 'loadFailed';
  const inLibrary = !linkedAgentId && !!data && !data.agentId;
  const name = data?.name;
  const title = data?.title;

  // A context value: a new object would rerender the header and the document with it.
  return useMemo(
    () => ({
      agentId,
      failure,
      inLibrary,
      name,
      retry: () => void mutate(),
      skillId,
      title,
      viewStore,
    }),
    [agentId, failure, inLibrary, mutate, name, skillId, title, viewStore],
  );
};
