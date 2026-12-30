import { afterEach, beforeEach, vi } from 'vitest';

import {
  AGENT_RUNTIME_HOST_OBSERVER,
  hostBridge,
  type HostObserver,
  type NewTopicOutcome,
  type RolloutFallback,
} from './agentRuntimeHostObservation';

/** What each test has counted so far of new topics, and of rounds the rollout could not keep. */
export function useCounted() {
  const newTopics: NewTopicOutcome[] = [];
  const fallbacks: RolloutFallback[] = [];
  let before: HostObserver | undefined;
  beforeEach(() => {
    newTopics.length = 0;
    fallbacks.length = 0;
    before = hostBridge[AGENT_RUNTIME_HOST_OBSERVER];
    hostBridge[AGENT_RUNTIME_HOST_OBSERVER] = {
      duration: vi.fn(),
      io: vi.fn(),
      newTopic: (outcome) => newTopics.push(outcome),
      rolloutFallback: (reason) => fallbacks.push(reason),
      volume: vi.fn(),
    };
  });
  afterEach(() => {
    hostBridge[AGENT_RUNTIME_HOST_OBSERVER] = before;
  });
  return { fallbacks, newTopics };
}

export const useCountedTopics = () => useCounted().newTopics;
