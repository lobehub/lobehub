import { useMemo, useState } from 'react';

import { useLocateAgentOwnedSkill } from '@/features/AgentOwnedSkillModal/useLocateAgentOwnedSkill';
import {
  type AgentOwnedSkillDetailViewStore,
  createDetailViewStore,
} from '@/features/AgentOwnedSkillModal/viewStore';
import { isTrpcErrorCode } from '@/utils/trpcError';

export interface PortalSkillState {
  /** Undefined until the owner is known; the link may carry only the skill id. */
  agentId?: string;
  /** Why the owner could not be found: the skill is gone, or the lookup itself failed. */
  failure?: 'loadFailed' | 'notFound';
  /** The skill's name as the owner lookup returned it, shown until the detail loads. */
  name?: string;
  retry: () => void;
  skillId: string;
  viewStore: AgentOwnedSkillDetailViewStore;
}

/** One skill shown in the portal: its owner, looked up when the link did not name it. */
export const usePortalSkillState = (skillId: string, linkedAgentId?: string): PortalSkillState => {
  const [viewStore] = useState(createDetailViewStore);
  const { data, error, mutate } = useLocateAgentOwnedSkill(linkedAgentId ? null : skillId);
  const agentId = linkedAgentId ?? data?.agentId;
  const failure =
    agentId || !error ? undefined : isTrpcErrorCode(error, 'NOT_FOUND') ? 'notFound' : 'loadFailed';
  const name = data?.name;

  // A context value: a new object would rerender the header and the document with it.
  return useMemo(
    () => ({ agentId, failure, name, retry: () => void mutate(), skillId, viewStore }),
    [agentId, failure, mutate, name, skillId, viewStore],
  );
};
