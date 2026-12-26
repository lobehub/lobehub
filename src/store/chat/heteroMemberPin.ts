import type { HeterogeneousReasoningEffort, HeterogeneousSpeedMode } from '@lobechat/types';
import { shallow } from 'zustand/shallow';
import { createWithEqualityFn } from 'zustand/traditional';

/*
 * Reasoning effort / speed a Workspace member picked for a shared heterogeneous
 * Agent while no topic existed. A member cannot change the Agent default, so
 * every topic they start with that Agent this session pins the pick instead
 * (see `snapshotAgentReasoning`). Kept apart from the chat store so the topic
 * snapshot can read it without importing the store it is part of.
 */

export interface HeteroMemberPin {
  effort?: HeterogeneousReasoningEffort;
  speed?: HeterogeneousSpeedMode;
}

interface HeteroMemberPinState {
  pins: Record<string /* agentId */, HeteroMemberPin>;
}

export const useHeteroMemberPinStore = createWithEqualityFn<HeteroMemberPinState>()(
  () => ({ pins: {} }),
  shallow,
);

/** The member's pick for `agentId`, merged with what they picked before. */
export const stageHeteroMemberPin = (agentId: string, pick: HeteroMemberPin): void => {
  useHeteroMemberPinStore.setState((state) => ({
    pins: {
      ...state.pins,
      [agentId]: {
        ...state.pins[agentId],
        ...(pick.effort === undefined ? {} : { effort: pick.effort }),
        ...(pick.speed === undefined ? {} : { speed: pick.speed }),
      },
    },
  }));
};

export const getHeteroMemberPin = (agentId: string): HeteroMemberPin | undefined =>
  useHeteroMemberPinStore.getState().pins[agentId];
