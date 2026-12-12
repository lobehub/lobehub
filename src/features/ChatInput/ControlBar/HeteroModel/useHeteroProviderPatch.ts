import type { HeterogeneousProviderConfig, HeteroSelection } from '@lobechat/types';
import { applyHeteroSelection } from '@lobechat/types';
import { useCallback } from 'react';

import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { stageHeteroMemberPin } from '@/store/chat/heteroMemberPin';

import { useTopicId } from '../../hooks/useTopicId';

/**
 * How a Workspace member of a shared Agent writes a pick. A member never edits
 * the shared default; their model choice is their own override (the same one a
 * native Agent uses), and everything else stays with the conversation.
 */
export interface HeteroMemberSelection {
  /** Whether the Agent's policy lets members pick their own model. */
  canSelectModel: boolean;
  /** Persists the member's own model (`agentModelOverrides`). */
  selectModel: (selection: { model: string; provider: string }) => Promise<unknown>;
}

export const useHeteroProviderPatch = ({
  agentId,
  enabled,
  member,
  provider,
}: {
  agentId?: string;
  enabled: boolean;
  /** Set when the caller is a member of a shared Workspace Agent. */
  member?: HeteroMemberSelection;
  provider: HeterogeneousProviderConfig | undefined;
}) => {
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  // This composer's conversation (see `useTopicId`), never the global active topic.
  const topicId = useTopicId();
  const updateTopicHeteroPin = useChatStore((s) => s.updateTopicHeteroPin);

  return useCallback(
    async (selection: HeteroSelection) => {
      if (!enabled || !agentId || !provider) return;

      // Model, effort and speed are topic-scoped once a topic exists (the topic
      // keeps its own pins, see `ChatTopic.model` / `ChatTopicMetadata.heteroEffort`
      // / `heteroSpeed`); mode still writes the shared agent config.
      const { effort, model: pickedModel, speed, ...agentSelection } = selection;
      // A member locked to the Agent's model keeps it; other dimensions still apply.
      const model = member && !member.canSelectModel ? undefined : pickedModel;

      if (topicId) {
        if (model !== undefined || effort !== undefined || speed !== undefined) {
          await updateTopicHeteroPin(topicId, {
            effort,
            model,
            provider: provider.type,
            ...(speed === undefined ? {} : { speed }),
          });
        }
        if (member || Object.keys(agentSelection).length === 0) return;
      }

      if (member) {
        // No topic yet: effort and speed go to the topics this member starts.
        if (effort !== undefined || speed !== undefined) {
          stageHeteroMemberPin(agentId, { effort, speed });
        }
        if (model !== undefined) await member.selectModel({ model, provider: provider.type });
        return;
      }

      await updateAgentConfigById(agentId, {
        agencyConfig: {
          heterogeneousProvider: applyHeteroSelection(
            provider,
            topicId ? agentSelection : selection,
          ),
        },
      });
    },
    [agentId, enabled, member, provider, topicId, updateAgentConfigById, updateTopicHeteroPin],
  );
};
