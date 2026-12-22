import type { SkillVisibility } from '@lobechat/types';

import { type ReplicaSyncResult } from '@/libs/replica';
import { mutate } from '@/libs/swr';
import { agentSkillService } from '@/services/skill';
import { getToolStoreState } from '@/store/tool';
import type { StoreSetter } from '@/store/types';
import { setNamespace } from '@/utils/storeDebug';

import { type AgentOwnedSkillState, initialState } from './initialState';
import { AgentOwnedSkillPrivateAction } from './privateAction';
import {
  agentOwnedSkillKey,
  type AgentOwnedSkillParams,
  ALL_AGENT_OWNED_SKILLS_SWR_KEY,
} from './projection';
import { useAgentOwnedSkillStore } from './store';

const n = setNamespace('agentOwnedSkill');

type Setter = StoreSetter<AgentOwnedSkillState>;

export class AgentOwnedSkillActionImpl {
  readonly #private: AgentOwnedSkillPrivateAction;
  readonly #set: Setter;

  constructor(set: Setter, privateAction: AgentOwnedSkillPrivateAction) {
    this.#set = set;
    this.#private = privateAction;
  }

  /**
   * Fetch orchestration for one agent's own skills. Read the rows with
   * `agentOwnedSkillSelectors.getSkillList`.
   */
  useFetchSkillList = (
    agentId?: string | null,
    { enabled = true }: { enabled?: boolean } = {},
  ): ReplicaSyncResult =>
    this.#private.list.useSync(agentId || null, { enabled, revalidateOnFocus: false });

  /** Fetch orchestration for one skill's detail; read it with `getSkillDetail`. */
  useFetchSkillDetail = (params?: AgentOwnedSkillParams | null): ReplicaSyncResult =>
    this.#private.detail.useSync(params?.agentId && params.skillId ? params : null, {
      revalidateOnFocus: false,
    });

  refreshSkillList = async (agentId?: string): Promise<void> => {
    await this.#private.list.revalidate(agentId);
  };

  /**
   * Re-reads an agent's own skills after a change made outside this store — a
   * document converted into a skill, an Agent Signal undo that published a
   * version: the list (fetched even when no list is mounted) and, with
   * `skillId`, that skill's detail when a modal shows it.
   */
  syncSkillChange = async (agentId: string, skillId?: string): Promise<void> => {
    await Promise.all([
      this.#private.list.fetch(agentId, { fresh: true }),
      skillId ? this.#private.detail.revalidate(agentOwnedSkillKey({ agentId, skillId })) : null,
    ]);
  };

  /**
   * Moves an agent's own skill into the library. The row leaves this agent's
   * list once the server confirms; the library list refreshes so the skill
   * shows up there. Errors reach the caller.
   */
  promoteSkill = async (
    params: AgentOwnedSkillParams & { visibility: SkillVisibility },
  ): Promise<void> => {
    const { agentId, skillId, visibility } = params;
    this.#set(
      (s) => ({ promotingSkillIds: [...s.promotingSkillIds, skillId] }),
      false,
      n('promoteSkill/start'),
    );
    try {
      await agentSkillService.promoteAgentOwned({ agentId, id: skillId, visibility });
      await Promise.all([
        this.#private.list.fetch(agentId, { fresh: true }),
        getToolStoreState().refreshAgentSkills(),
        mutate(ALL_AGENT_OWNED_SKILLS_SWR_KEY),
      ]);
    } finally {
      this.#set(
        (s) => ({ promotingSkillIds: s.promotingSkillIds.filter((id) => id !== skillId) }),
        false,
        n('promoteSkill/end'),
      );
    }
  };

  /**
   * Deletes an agent's own skill with its version history. The row leaves the
   * agent's list and the cross-agent list once the server confirms. Errors
   * reach the caller.
   */
  deleteSkill = async (params: AgentOwnedSkillParams): Promise<void> => {
    const { agentId, skillId } = params;
    await agentSkillService.deleteAgentOwned({ agentId, id: skillId });
    await Promise.all([
      this.#private.list.fetch(agentId, { fresh: true }),
      mutate(ALL_AGENT_OWNED_SKILLS_SWR_KEY),
    ]);
  };

  reset = (): void => {
    this.#set(initialState, false, n('reset'));
  };
}

const { getState, setState } = useAgentOwnedSkillStore;

export const agentOwnedSkillActions = new AgentOwnedSkillActionImpl(
  setState,
  new AgentOwnedSkillPrivateAction(setState, getState),
);
