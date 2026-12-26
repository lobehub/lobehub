import type { SkillVisibility } from '@lobechat/types';

import { cacheScope, type ReplicaSyncResult } from '@/libs/replica';
import { mutate } from '@/libs/swr';
import { agentSkillService } from '@/services/skill';
import { getAgentStoreState } from '@/store/agent';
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
  readonly #get: () => AgentOwnedSkillState;
  readonly #set: Setter;

  constructor(
    set: Setter,
    get: () => AgentOwnedSkillState,
    privateAction: AgentOwnedSkillPrivateAction,
  ) {
    this.#set = set;
    this.#get = get;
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

  /**
   * Seed the persisted list and the routed skill's persisted content before the
   * skill page mounts, so its first frame is the skill rather than a loader.
   */
  preHydrateSkillPage = async ({
    agentId,
    skillId,
  }: Partial<AgentOwnedSkillParams>): Promise<void> => {
    if (!agentId) return;

    const scope = cacheScope.get();
    // The slots may still hold the previous identity's rows; drop them before seeding.
    this.#private.list.ensureScope(scope);
    this.#private.detail.ensureScope(scope);
    await Promise.all([
      this.#private.list.hydrate(agentId, scope),
      skillId ? this.#private.detail.hydrate({ agentId, skillId }, scope) : null,
    ]);
  };

  /**
   * Warm a skill's content before it is opened (its entry is hovered). A skill
   * already in memory sends nothing: its page confirms it on open. Failures
   * stay silent, as opening the skill reads it again and reports there.
   */
  prefetchSkillDetail = async (params: AgentOwnedSkillParams): Promise<void> => {
    if (this.#get().agentOwnedSkillDetailMap[agentOwnedSkillKey(params)]) return;
    try {
      await this.#private.detail.fetch(params);
    } catch {
      // Best effort.
    }
  };

  refreshSkillList = async (agentId?: string): Promise<void> => {
    await this.#private.list.revalidate(agentId);
  };

  /**
   * Re-reads an agent's own skills after a change made outside this store — the
   * agent writing one in a conversation, a document converted into a skill, an
   * Agent Signal undo that published a version: the list (fetched even when no
   * list is mounted), the cross-agent list, and the detail of `skillId` when it
   * is on screen. Without `skillId`, every detail on screen.
   */
  syncSkillChange = async (agentId: string, skillId?: string): Promise<void> => {
    await Promise.all([
      this.#private.list.fetch(agentId, { fresh: true }),
      this.#private.detail.revalidate(
        skillId ? agentOwnedSkillKey({ agentId, skillId }) : undefined,
      ),
      mutate(ALL_AGENT_OWNED_SKILLS_SWR_KEY),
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
      await this.#syncOwnerChange(agentId);
      this.#private.detail.remove(agentOwnedSkillKey(params));
    } finally {
      this.#set(
        (s) => ({ promotingSkillIds: s.promotingSkillIds.filter((id) => id !== skillId) }),
        false,
        n('promoteSkill/end'),
      );
    }
  };

  /**
   * Makes a library skill one agent's own, the reverse of {@link promoteSkill}.
   * Errors reach the caller.
   */
  moveSkillToAgent = async ({ agentId, skillId }: AgentOwnedSkillParams): Promise<void> => {
    await agentSkillService.moveToAgentOwned({ agentId, id: skillId });
    await this.#syncOwnerChange(agentId);
  };

  /**
   * Re-reads what shows who has a skill after it moved between the library and
   * an agent. The agent's config is part of it: the server rewrote its
   * `plugins`, and a later save from a stale copy would undo that.
   */
  #syncOwnerChange = async (agentId: string): Promise<void> => {
    await Promise.all([
      this.#private.list.fetch(agentId, { fresh: true }),
      getToolStoreState().refreshAgentSkills(),
      getAgentStoreState().internal_refreshAgentConfig(agentId),
      mutate(ALL_AGENT_OWNED_SKILLS_SWR_KEY),
    ]);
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
    // Last, so an open page keeps the skill until its host navigates away.
    this.#private.detail.remove(agentOwnedSkillKey(params));
  };

  reset = (): void => {
    this.#set(initialState, false, n('reset'));
  };
}

const { getState, setState } = useAgentOwnedSkillStore;

export const agentOwnedSkillActions = new AgentOwnedSkillActionImpl(
  setState,
  getState,
  new AgentOwnedSkillPrivateAction(setState, getState),
);
