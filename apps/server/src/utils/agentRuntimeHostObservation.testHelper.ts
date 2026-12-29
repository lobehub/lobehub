import { afterEach, beforeEach, vi } from 'vitest';

import {
  AGENT_RUNTIME_HOST_OBSERVER,
  hostBridge,
  type HostObserver,
  type NewTopicOutcome,
} from './agentRuntimeHostObservation';

/** What each test has counted of new topics so far. */
export function useCountedTopics() {
  const counted: NewTopicOutcome[] = [];
  let before: HostObserver | undefined;
  beforeEach(() => {
    counted.length = 0;
    before = hostBridge[AGENT_RUNTIME_HOST_OBSERVER];
    hostBridge[AGENT_RUNTIME_HOST_OBSERVER] = {
      duration: vi.fn(),
      io: vi.fn(),
      newTopic: (outcome) => counted.push(outcome),
      volume: vi.fn(),
    };
  });
  afterEach(() => {
    hostBridge[AGENT_RUNTIME_HOST_OBSERVER] = before;
  });
  return counted;
}
