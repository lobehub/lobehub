import { afterEach, beforeEach, vi } from 'vitest';

import {
  hostBridge,
  type HostObserver,
  LOOP_HOST_OBSERVER,
  type NewTopicOutcome,
} from './loopHostObservation';

/** What each test has counted of new topics so far. */
export function useCountedTopics() {
  const counted: NewTopicOutcome[] = [];
  let before: HostObserver | undefined;
  beforeEach(() => {
    counted.length = 0;
    before = hostBridge[LOOP_HOST_OBSERVER];
    hostBridge[LOOP_HOST_OBSERVER] = {
      duration: vi.fn(),
      io: vi.fn(),
      newTopic: (outcome) => counted.push(outcome),
      volume: vi.fn(),
    };
  });
  afterEach(() => {
    hostBridge[LOOP_HOST_OBSERVER] = before;
  });
  return counted;
}
