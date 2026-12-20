import type { AgentHarness } from '@lobechat/types';

/** Existing topics never inherit a later change to the agent's default. */
export const routesThroughGo = (
  topicId: string | null | undefined,
  harness: AgentHarness | undefined,
  newTopicHarness: AgentHarness | undefined,
): boolean => (topicId ? harness : newTopicHarness) === 'go-v1';
