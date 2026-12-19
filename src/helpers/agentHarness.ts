import type { AgentHarness } from '@lobechat/types';

import { getAgentStoreState } from '@/store/agent';

import { routesThroughGo } from './gatewayMode';

/** Reads the shared agent property only for the first send. Neither the
 * current user's Lab preference nor configuration ACLs affect execution.
 */
export const usesGoHarness = (
  agentId: string | undefined,
  topicId: string | null | undefined,
  harness: AgentHarness | undefined,
): boolean =>
  routesThroughGo(
    topicId,
    harness,
    !topicId && agentId
      ? getAgentStoreState()?.agentMap?.[agentId]?.chatConfig?.newTopicHarness
      : undefined,
  );
